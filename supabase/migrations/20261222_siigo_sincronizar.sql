-- Copia de las facturas de Siigo en Helpdesk (cada 30 min) y licencias automáticas.
create table public.siigo_clientes (
  nit text primary key check (char_length(nit) between 3 and 20),
  nombre text not null, correo text, contacto text,
  actualizado_en timestamptz not null default now()
);
create table public.siigo_facturas (
  siigo_id text primary key,
  numero text not null unique,
  fecha date not null,
  nit text not null,
  total numeric(14,2) not null,
  items jsonb not null default '[]',
  dian_estado text, cufe text,
  anulada boolean not null default false,
  nota_credito text,
  creada timestamptz not null default now(),
  licencias_revisadas boolean not null default false
);
create index siigo_facturas_nit_idx on public.siigo_facturas (nit, fecha desc);
create index siigo_facturas_fecha_idx on public.siigo_facturas (fecha desc);
create table public.siigo_sync (
  id integer primary key default 1 check (id = 1),
  ultima_ok timestamptz, ultimo_error text, resumen jsonb,
  licencias_desde timestamptz not null default now()
);
insert into public.siigo_sync (id) values (1);
alter table public.licencias add column nit text check (char_length(nit) between 3 and 20);

alter table public.siigo_clientes enable row level security;
alter table public.siigo_facturas enable row level security;
alter table public.siigo_sync enable row level security;
revoke all on public.siigo_clientes, public.siigo_facturas, public.siigo_sync from anon, authenticated;
grant select on public.siigo_clientes, public.siigo_facturas, public.siigo_sync to authenticated;
create policy siigo_clientes_dueno on public.siigo_clientes for select to authenticated using ((select public.fin_es_dueno()));
create policy siigo_facturas_dueno on public.siigo_facturas for select to authenticated using ((select public.fin_es_dueno()));
create policy siigo_sync_dueno on public.siigo_sync for select to authenticated using ((select public.fin_es_dueno()));

-- Qué clase de licencia es una línea de factura (null = no es licencia).
create function public.siigo_tipo_licencia(p text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p is null or char_length(p) > 200 then null
    when p ~* '^\s*(soporte|mano de obra|mantenim|configurac|instalac|activac|reparac|revisi)' then null
    when p ~* '(axi[oó]n|axiom|shield|sjield)' then 'shield'
    when p ~* '(antivirus|nod\s*-?32|\meset\M|bitdefender|kaspersky|mcafee|norton)' then 'antivirus'
    when p ~* '(office|microsoft)\s*365|\m365\M.*\mlic|\mlic\M.*\m365\M' then 'office365'
    when p ~* '\mdominio\M' then 'dominio'
    when p ~* '\mhosting\M' then 'hosting'
    when p ~* '\mvps\M' then 'vps'
  end $$;

-- Recibe lo que trajo la Edge Function y lo guarda. Todo o nada.
create function public.siigo_procesar(p_facturas jsonb, p_notas jsonb, p_clientes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare f record; it jsonb; k text; t text; l public.licencias; n integer; cli public.fin_clientes; emp uuid; nom text;
  v numeric; c integer; ini date; ven date; corte timestamptz;
  n_fac integer := 0; n_lic integer := 0; n_ren integer := 0; faltan text[] := '{}';
begin
  select licencias_desde into corte from public.siigo_sync where id = 1 for update;

  insert into public.siigo_clientes (nit, nombre, correo, contacto)
  select x->>'nit', left(x->>'nombre', 200), nullif(left(x->>'correo', 160), ''), nullif(left(x->>'contacto', 120), '')
  from jsonb_array_elements(coalesce(p_clientes, '[]')) x where coalesce(x->>'nit','') <> '' and coalesce(x->>'nombre','') <> ''
  on conflict (nit) do update set nombre = excluded.nombre, correo = coalesce(excluded.correo, public.siigo_clientes.correo),
    contacto = coalesce(excluded.contacto, public.siigo_clientes.contacto), actualizado_en = now();

  insert into public.siigo_facturas (siigo_id, numero, fecha, nit, total, items, dian_estado, cufe, anulada, creada, licencias_revisadas)
  select x->>'id', x->>'numero', (x->>'fecha')::date, x->>'nit', (x->>'total')::numeric, coalesce(x->'items', '[]'),
    x->>'dian', x->>'cufe', coalesce((x->>'anulada')::boolean, false), coalesce((x->>'creada')::timestamptz, now()),
    coalesce((x->>'creada')::timestamptz, now()) < corte
  from jsonb_array_elements(coalesce(p_facturas, '[]')) x
  on conflict (siigo_id) do update set total = excluded.total, items = excluded.items, dian_estado = excluded.dian_estado,
    cufe = excluded.cufe, anulada = public.siigo_facturas.anulada or excluded.anulada;

  update public.siigo_facturas s set anulada = true, nota_credito = x.numero
  from (select y->>'factura_id' fid, max(y->>'numero') numero, sum((y->>'total')::numeric) total
        from jsonb_array_elements(coalesce(p_notas, '[]')) y group by 1) x
  where s.siigo_id = x.fid and x.total >= s.total - 1 and s.nota_credito is null;

  -- 1) A Finanzas, desde que la app lleva cuentas. Se espera 10 minutos para no
  --    chocar con una factura que se esté emitiendo desde Helpdesk en ese momento.
  for f in select * from public.siigo_facturas where fecha >= '2026-12-01' and creada < now() - interval '10 minutes' order by fecha, numero loop
    if exists (select 1 from public.fin_facturas x where x.numero = f.numero) then
      update public.fin_facturas x set siigo_id = f.siigo_id, dian_estado = coalesce(f.dian_estado, x.dian_estado), cufe = coalesce(f.cufe, x.cufe),
        estado = case when f.anulada then 'anulada' else x.estado end
      where x.numero = f.numero and (x.siigo_id is distinct from f.siigo_id or (f.anulada and x.estado <> 'anulada')
        or (f.dian_estado is not null and x.dian_estado is distinct from f.dian_estado) or (f.cufe is not null and x.cufe is distinct from f.cufe));
      continue;
    end if;
    select * into cli from public.fin_clientes where nit = f.nit;
    if not found then
      begin
        insert into public.fin_clientes (nombre_siigo, nit, correo_facturacion, contacto_facturacion, notas)
        select s.nombre, s.nit, s.correo, s.contacto, 'Traído de Siigo' from public.siigo_clientes s where s.nit = f.nit returning * into cli;
      exception when not_null_violation or check_violation then cli := null; end;
      if cli.id is null then faltan := faltan || f.numero; continue; end if;
    end if;
    insert into public.fin_facturas (cliente_id, numero, fecha, mes_servicio, total, correo_enviado_a, estado, siigo_id, dian_estado, cufe, notas)
    values (cli.id, f.numero, f.fecha, date_trunc('month', f.fecha)::date, f.total, null,
      case when f.anulada then 'anulada' else 'aprobada' end, f.siigo_id, f.dian_estado, f.cufe, 'Traída de Siigo');
    n_fac := n_fac + 1;
  end loop;

  -- 2) Licencias: cada venta nueva renueva la que ya existe o crea una por confirmar.
  for f in select * from public.siigo_facturas where not licencias_revisadas and not anulada and creada < now() - interval '10 minutes' order by creada loop
    select nombre into nom from public.siigo_clientes where nit = f.nit;
    select case when count(*) = 1 then (array_agg(s.empresa_id))[1] end into emp
      from public.fin_cliente_sedes s join public.fin_clientes fc on fc.id = s.cliente_id where fc.nit = f.nit;
    for it in select * from jsonb_array_elements(f.items) loop
      k := public.siigo_tipo_licencia(it->>'descripcion');
      continue when k is null;
      t := case when k in ('shield','antivirus') then k else 'otro' end;
      v := nullif(greatest(coalesce((it->>'total')::numeric, 0), 0), 0);
      c := least(greatest(coalesce(round((it->>'cantidad')::numeric)::integer, 1), 1), 1000);
      ini := f.fecha; ven := (f.fecha + interval '1 year')::date;
      select count(*) into n from public.licencias x where x.nit = f.nit and x.estado = 'activa' and x.tipo = t
        and (t <> 'otro' or public.siigo_tipo_licencia(x.servicio) = k) and x.vence between f.fecha - 365 and f.fecha + 120 and x.factura is distinct from f.numero;
      if n = 1 then
        select * into l from public.licencias x where x.nit = f.nit and x.estado = 'activa' and x.tipo = t
          and (t <> 'otro' or public.siigo_tipo_licencia(x.servicio) = k) and x.vence between f.fecha - 365 and f.fecha + 120 and x.factura is distinct from f.numero for update;
        ven := (f.fecha + make_interval(months => l.meses))::date;
        insert into public.licencias_renovaciones (licencia_id, desde, hasta, valor, moneda) values (l.id, ini, ven, v, 'COP') on conflict do nothing;
        update public.licencias set inicio = ini, vence = ven, valor_anual = coalesce(v, valor_anual), moneda = 'COP', factura = f.numero, aviso_umbral = null where id = l.id;
        n_ren := n_ren + 1;
        continue;
      end if;
      -- Ya se había renovado a mano ("Ya pagó") y la factura llegó después: solo se anota.
      select count(*) into n from public.licencias x where x.nit = f.nit and x.estado = 'activa' and x.tipo = t
        and (t <> 'otro' or public.siigo_tipo_licencia(x.servicio) = k) and x.vence > f.fecha + 120
        and exists (select 1 from public.licencias_renovaciones r where r.licencia_id = x.id and r.renovada_en > now() - interval '60 days');
      if n = 1 then
        update public.licencias x set factura = f.numero, valor_anual = coalesce(v, x.valor_anual), moneda = 'COP' where x.nit = f.nit and x.estado = 'activa' and x.tipo = t
          and (t <> 'otro' or public.siigo_tipo_licencia(x.servicio) = k) and x.vence > f.fecha + 120
          and exists (select 1 from public.licencias_renovaciones r where r.licencia_id = x.id and r.renovada_en > now() - interval '60 days');
        n_ren := n_ren + 1;
      elsif not exists (select 1 from public.licencias x where x.nit = f.nit and x.factura = f.numero and x.tipo = t and (t <> 'otro' or public.siigo_tipo_licencia(x.servicio) = k)) then
        insert into public.licencias (empresa_id, cliente_nombre, nit, tipo, servicio, cantidad, valor_anual, moneda, inicio, vence, fecha_confirmada, contacto_nombre, contacto_correo, factura, notas)
        select emp, case when emp is null then left(coalesce(nom, f.nit), 120) end, f.nit, t, left(btrim(it->>'descripcion'), 120), c, v, 'COP', ini, ven, false,
          left(s.contacto, 120), case when s.correo ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then s.correo end, f.numero, 'Creada sola desde la factura. Contada a 12 meses: confirma la fecha.'
        from (select 1) z left join public.siigo_clientes s on s.nit = f.nit;
        insert into public.mis_pendientes (texto, detalle, prioridad)
        values (left('Revisar licencia nueva: ' || coalesce(nom, f.nit) || ' - ' || (it->>'descripcion'), 500),
          'Salió de la factura ' || f.numero || '. Entra a Licencias y confirma la fecha' || case when t = 'antivirus' then ' y los equipos.' else '.' end, 'normal');
        n_lic := n_lic + 1;
      end if;
    end loop;
    update public.siigo_facturas set licencias_revisadas = true where siigo_id = f.siigo_id;
  end loop;

  update public.siigo_sync set ultima_ok = now(), ultimo_error = null,
    resumen = jsonb_build_object('leidas', jsonb_array_length(coalesce(p_facturas, '[]')), 'facturas_nuevas', n_fac, 'licencias_nuevas', n_lic, 'licencias_renovadas', n_ren, 'sin_correo', to_jsonb(faltan)) where id = 1;
  return (select resumen from public.siigo_sync where id = 1);
end $$;

create function public.siigo_nits_sin_datos(p_nits text[]) returns setof text
language sql stable security definer set search_path = '' as $$
  select distinct x from unnest(p_nits) x where x <> '' and not exists (select 1 from public.siigo_clientes c where c.nit = x and (c.correo is not null or c.actualizado_en > now() - interval '1 day')) $$;

-- Llave para que solo la tarea programada (o el dueño con su sesión) pueda sincronizar.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'siigo_sync_token');
create function public.siigo_sync_token_ok(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(char_length(p) = 64 and exists (select 1 from vault.decrypted_secrets where name = 'siigo_sync_token' and decrypted_secret = p), false) $$;

revoke all on function public.siigo_procesar(jsonb, jsonb, jsonb), public.siigo_nits_sin_datos(text[]), public.siigo_sync_token_ok(text), public.siigo_tipo_licencia(text) from public, anon, authenticated;
grant execute on function public.siigo_procesar(jsonb, jsonb, jsonb), public.siigo_nits_sin_datos(text[]), public.siigo_sync_token_ok(text) to service_role;
grant update on public.siigo_sync to service_role;

select cron.schedule('siigo-sincronizar', '7,37 * * * *', $c$
  select net.http_post(url := 'https://jkeqpwzricshyibqyose.supabase.co/functions/v1/siigo-sincronizar',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'siigo_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 60000) $c$);
