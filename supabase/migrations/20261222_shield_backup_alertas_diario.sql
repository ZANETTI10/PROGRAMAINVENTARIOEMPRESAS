-- SAG Shield: historial de backups, alertas de red, resumen diario y lista de bloqueo.
alter table public.mikrotik_routers
  add column if not exists huella jsonb,
  add column if not exists caido_desde timestamptz;

create table public.mikrotik_respaldos (
  id uuid primary key default gen_random_uuid(),
  router_id uuid not null references public.mikrotik_routers(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  lote text not null check (char_length(lote) <= 80),
  creado_en timestamptz not null default now(),
  version text,
  partes integer not null check (partes between 1 and 200),
  recibidas integer not null default 0,
  completo boolean not null default false,
  cambio boolean,
  hash text,
  contenido text not null default '',
  unique (router_id, lote)
);
create index mikrotik_respaldos_router_idx on public.mikrotik_respaldos (router_id, creado_en desc);
create index mikrotik_respaldos_empresa_idx on public.mikrotik_respaldos (empresa_id);

create table public.alertas_red (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  router_id uuid references public.mikrotik_routers(id) on delete cascade,
  tipo text not null check (tipo in ('caido','recuperado','reinicio','cambio','salida_maliciosa','respaldo')),
  nivel text not null check (nivel in ('alta','media','info')),
  titulo text not null,
  detalle text,
  creado_en timestamptz not null default now(),
  visto_en timestamptz
);
create index alertas_red_recientes_idx on public.alertas_red (creado_en desc);
create index alertas_red_empresa_idx on public.alertas_red (empresa_id, creado_en desc);
create index alertas_red_router_idx on public.alertas_red (router_id);

create table public.mikrotik_diario (
  router_id uuid not null references public.mikrotik_routers(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  dia date not null,
  reportes integer not null default 0,
  bloqueados bigint not null default 0,
  lista_entrada bigint not null default 0,
  lista_salida bigint not null default 0,
  cpu_max integer not null default 0,
  dispositivos_max integer not null default 0,
  bajada_max bigint not null default 0,
  subida_max bigint not null default 0,
  caidas integer not null default 0,
  minutos_caido integer not null default 0,
  primary key (router_id, dia)
);
create index mikrotik_diario_empresa_idx on public.mikrotik_diario (empresa_id, dia);

create table public.shield_lista (
  red cidr primary key,
  actualizado_en timestamptz not null default now()
);

alter table public.mikrotik_respaldos enable row level security;
alter table public.alertas_red enable row level security;
alter table public.mikrotik_diario enable row level security;
alter table public.shield_lista enable row level security;
revoke all on public.mikrotik_respaldos, public.alertas_red, public.mikrotik_diario, public.shield_lista from anon, authenticated;
grant select on public.mikrotik_respaldos, public.alertas_red, public.mikrotik_diario to authenticated;
grant update (visto_en) on public.alertas_red to authenticated;
-- El contenido de un backup describe toda la red: solo administradores.
create policy respaldos_solo_admin on public.mikrotik_respaldos for select to authenticated using ((select is_admin()));
create policy alertas_ver on public.alertas_red for select to authenticated using ((select es_miembro()));
create policy alertas_marcar on public.alertas_red for update to authenticated using ((select es_miembro())) with check ((select es_miembro()));
create policy diario_ver on public.mikrotik_diario for select to authenticated using ((select es_miembro()));

-- Diferencia de un contador que se puede reiniciar o bajar si se quita una regla.
create function public._red_delta(nuevo bigint, viejo bigint, reinicio boolean) returns bigint
language sql immutable set search_path = '' as $$
  select case when nuevo is null then 0 when viejo is null then 0
              when nuevo >= viejo then nuevo - viejo when reinicio then nuevo else 0 end $$;

-- Recibe el reporte de cada minuto (solo la llama la funcion mikrotik-reporte).
create function public.mikrotik_recibir(p_token text, p_serial text, p_reporte jsonb, p_huella jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare emp uuid; r public.mikrotik_routers; s jsonb := p_reporte->'sistema'; v jsonb; k text; reinicio boolean;
  hoy date := (now() at time zone 'America/Bogota')::date; mins integer; d_sal bigint; wan jsonb;
  nombres jsonb := '{"usuarios":"los usuarios","servicios":"los servicios de acceso","puertos":"los puertos publicados","dns":"el DNS","tareas":"las tareas programadas","scripts":"los scripts","proxy":"el proxy o SOCKS","vpn":"los usuarios de VPN","firewall":"las reglas del firewall"}';
begin
  select empresa_id into emp from public.mikrotik_tokens where token = p_token and activo;
  if emp is null then return 'token'; end if;
  select * into r from public.mikrotik_routers where empresa_id = emp and serial = p_serial for update;
  if not found then return 'router'; end if;
  v := r.reporte->'sistema';
  reinicio := coalesce((s->>'uptime_s')::bigint < (v->>'uptime_s')::bigint, false);

  if r.caido_desde is not null then
    mins := greatest(1, round(extract(epoch from now() - r.caido_desde) / 60));
    insert into public.alertas_red (empresa_id, router_id, tipo, nivel, titulo, detalle)
    values (emp, r.id, 'recuperado', 'info', 'Volvió a reportar', 'Estuvo sin reportar ' || mins || ' minutos.');
  end if;
  if reinicio then
    insert into public.alertas_red (empresa_id, router_id, tipo, nivel, titulo, detalle)
    values (emp, r.id, 'reinicio', 'media', 'El router se reinició', 'Lleva encendido ' || coalesce(s->>'uptime', '?') || '.');
  end if;

  if r.huella is not null then
    for k in select jsonb_object_keys(p_huella) loop
      if r.huella ? k and r.huella->>k is distinct from p_huella->>k then
        insert into public.alertas_red (empresa_id, router_id, tipo, nivel, titulo, detalle)
        values (emp, r.id, 'cambio', case when k in ('usuarios','servicios','puertos','proxy','vpn','dns') then 'alta' else 'media' end,
          'Cambiaron ' || coalesce(nombres->>k, k),
          left('Antes: ' || coalesce(nullif(r.huella->>k, ''), 'nada') || E'\nAhora: ' || coalesce(nullif(p_huella->>k, ''), 'nada'), 2000));
      end if;
    end loop;
  end if;

  d_sal := public._red_delta((s->>'lista_salida')::bigint, (v->>'lista_salida')::bigint, reinicio);
  if d_sal > 0 and not exists (select 1 from public.alertas_red a where a.router_id = r.id and a.tipo = 'salida_maliciosa' and a.creado_en > now() - interval '12 hours') then
    insert into public.alertas_red (empresa_id, router_id, tipo, nivel, titulo, detalle)
    values (emp, r.id, 'salida_maliciosa', 'alta', 'Un equipo del local intentó conectarse a una red maliciosa',
      'El router lo bloqueó. Conviene revisar qué equipo fue y pasarle antivirus.');
  end if;

  select i into wan from jsonb_array_elements(p_reporte->'interfaces') i where i->>'nombre' = r.wan_interface limit 1;
  insert into public.mikrotik_diario as d (router_id, empresa_id, dia, reportes, bloqueados, lista_entrada, lista_salida, cpu_max, dispositivos_max, bajada_max, subida_max, caidas, minutos_caido)
  values (r.id, emp, hoy, 1,
    public._red_delta((s->>'bloqueados')::bigint, (v->>'bloqueados')::bigint, reinicio),
    public._red_delta((s->>'lista_entrada')::bigint, (v->>'lista_entrada')::bigint, reinicio), d_sal,
    coalesce((s->>'cpu')::int, 0), coalesce((s->>'dispositivos')::int, 0),
    coalesce((wan->>'rx_bps')::bigint, 0), coalesce((wan->>'tx_bps')::bigint, 0),
    case when mins is null then 0 else 1 end, coalesce(mins, 0))
  on conflict (router_id, dia) do update set
    reportes = d.reportes + 1, bloqueados = d.bloqueados + excluded.bloqueados,
    lista_entrada = d.lista_entrada + excluded.lista_entrada, lista_salida = d.lista_salida + excluded.lista_salida,
    cpu_max = greatest(d.cpu_max, excluded.cpu_max), dispositivos_max = greatest(d.dispositivos_max, excluded.dispositivos_max),
    bajada_max = greatest(d.bajada_max, excluded.bajada_max), subida_max = greatest(d.subida_max, excluded.subida_max),
    caidas = d.caidas + excluded.caidas, minutos_caido = d.minutos_caido + excluded.minutos_caido;

  update public.mikrotik_routers set reporte = p_reporte, reporte_en = now(), caido_desde = null,
    huella = case when p_huella = '{}'::jsonb then huella else coalesce(huella, '{}'::jsonb) || p_huella end
  where id = r.id;
  return 'ok';
end $$;

-- Cada minuto: routers que reportaban y llevan mas de 5 minutos callados.
create function public.mikrotik_vigilar() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  with c as (
    update public.mikrotik_routers set caido_desde = reporte_en
    where reporte_en < now() - interval '5 minutes' and caido_desde is null
    returning id, empresa_id, reporte_en)
  insert into public.alertas_red (empresa_id, router_id, tipo, nivel, titulo, detalle)
  select empresa_id, id, 'caido', 'alta', 'El router dejó de reportar',
    'Último reporte: ' || to_char(reporte_en at time zone 'America/Bogota', 'DD/MM HH24:MI') || '. Puede ser internet, energía o el router.' from c;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public._red_delta(bigint, bigint, boolean), public.mikrotik_recibir(text, text, jsonb, jsonb), public.mikrotik_vigilar() from public, anon, authenticated;
grant execute on function public.mikrotik_recibir(text, text, jsonb, jsonb), public._red_delta(bigint, bigint, boolean) to service_role;
grant all on public.mikrotik_respaldos, public.alertas_red, public.mikrotik_diario, public.shield_lista to service_role;

-- Los "respaldos" que llegaron vacios no cuentan como respaldo.
update public.mikrotik_routers set respaldo_en = null where respaldo_en is not null and coalesce(respaldo_config, '') = '';

select cron.schedule('vigilar-mikrotik-cada-minuto', '* * * * *', 'select public.mikrotik_vigilar()');
