-- Licencias: tipo, fecha por confirmar y en qué computadores está cada una.
alter table public.licencias
  add column tipo text not null default 'otro' check (tipo in ('antivirus','shield','otro')),
  add column referencia text check (char_length(referencia) <= 80),
  add column fecha_confirmada boolean not null default true;
comment on column public.licencias.referencia is 'Id publico de la suscripcion. Nunca la clave de activacion.';
update public.licencias set tipo = 'shield' where servicio ilike 'SAG Shield%';
update public.licencias set tipo = 'antivirus' where servicio ilike 'Antivirus%';
update public.licencias set fecha_confirmada = false where notas ilike 'FECHA POR CONFIRMAR%';

create table public.licencias_equipos (
  licencia_id uuid not null references public.licencias(id) on delete cascade,
  equipo_id uuid not null references public.equipos(id) on delete cascade,
  creado_en timestamptz not null default now(),
  primary key (licencia_id, equipo_id)
);
create index licencias_equipos_equipo_idx on public.licencias_equipos (equipo_id);
alter table public.licencias_equipos enable row level security;
revoke all on public.licencias_equipos from anon, authenticated;
grant select on public.licencias_equipos to authenticated;
create policy licencias_equipos_solo_dueno on public.licencias_equipos for select to authenticated
  using ((select public.fin_es_dueno()));

-- Reemplaza la lista de equipos de una licencia. Solo equipos de la misma empresa.
create function public.licencia_asignar_equipos(p_licencia uuid, p_equipos uuid[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare l public.licencias; ids uuid[]; n integer;
begin
  if not public.fin_es_dueno() then raise exception 'No autorizado'; end if;
  select * into l from public.licencias where id = p_licencia for update;
  if not found then raise exception 'Licencia no encontrada'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_equipos, '{}')) x;
  if cardinality(ids) > l.cantidad then raise exception 'Hay más equipos que licencias'; end if;
  select count(*) into n from public.equipos where id = any(ids) and empresa_id = l.empresa_id;
  if n <> cardinality(ids) then raise exception 'Hay equipos que no son de esa empresa'; end if;
  delete from public.licencias_equipos where licencia_id = l.id and equipo_id <> all(ids);
  insert into public.licencias_equipos (licencia_id, equipo_id) select l.id, unnest(ids) on conflict do nothing;
  return n;
end $$;
revoke all on function public.licencia_asignar_equipos(uuid, uuid[]) from public, anon;
grant execute on function public.licencia_asignar_equipos(uuid, uuid[]) to authenticated;

-- Cuántos MikroTik tiene cada empresa (sin exponer host ni credenciales).
create function public.licencias_routers() returns table (empresa_id uuid, routers bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_es_dueno() then raise exception 'No autorizado'; end if;
  return query select m.empresa_id, count(*) from public.mikrotik_routers m group by m.empresa_id;
end $$;
revoke all on function public.licencias_routers() from public, anon;
grant execute on function public.licencias_routers() to authenticated;

create or replace function public.licencias_avisar() returns integer
language plpgsql security definer set search_path = '' as $$
declare l record; dias integer; umbral integer; n integer := 0; pcs text;
  hoy date := (now() at time zone 'America/Bogota')::date;
begin
  for l in select li.*, e.nombre as empresa from public.licencias li join public.empresas e on e.id = li.empresa_id
           where li.estado = 'activa' and li.vence <= hoy + 60 for update of li loop
    dias := l.vence - hoy;
    umbral := case when dias <= 0 then 0 when dias <= 7 then 7 when dias <= 30 then 30 else 60 end;
    if l.aviso_umbral is null or umbral < l.aviso_umbral then
      select string_agg(coalesce(q.nombre_red, 'sin nombre'), ', ' order by q.nombre_red) into pcs
        from public.licencias_equipos le join public.equipos q on q.id = le.equipo_id where le.licencia_id = l.id;
      insert into public.mis_pendientes (texto, detalle, fecha_limite, prioridad)
      values (
        left('Cobrar licencia: ' || l.empresa || ' - ' || l.servicio
          || case when dias < 0 then ' (vencida)' when dias = 0 then ' (vence hoy)' else ' (vence en ' || dias || ' días)' end, 500),
        left('Vence ' || to_char(l.vence, 'DD/MM/YYYY')
          || case when l.fecha_confirmada then '' else ' (fecha por confirmar)' end || '. Valor: '
          || coalesce(l.moneda || ' ' || l.valor_anual::text, 'sin definir')
          || '. Hablar con: ' || coalesce(l.contacto_nombre, 'sin definir')
          || coalesce(' · ' || l.contacto_celular, '') || coalesce(' · ' || l.contacto_correo, '')
          || coalesce('. Equipos: ' || pcs, ''), 2000),
        case when umbral = 0 then hoy else hoy + 2 end,
        case when umbral <= 7 then 'alta' else 'normal' end);
      update public.licencias set aviso_umbral = umbral where id = l.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.licencias_avisar() from public, anon, authenticated;
