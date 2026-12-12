-- ============================================================
-- Helpdesk TI — esquema de base de datos para Supabase
-- ============================================================
-- Cómo usar: entra a tu proyecto de Supabase -> "SQL Editor" ->
-- "New query" -> pega TODO este archivo -> Run. Se puede correr
-- una sola vez (crea tablas, seguridad y el disparador de usuarios
-- nuevos).
-- ============================================================

-- Empresas (clientes)
create table if not exists empresas (
  id uuid primary key default gen_random_uuid(),
  nombre text not null unique,
  created_at timestamptz default now()
);

-- Perfil de cada usuario que inicia sesión (técnico o admin)
create table if not exists usuarios_perfil (
  id uuid primary key references auth.users(id) on delete cascade,
  nombre text,
  rol text not null default 'tecnico' check (rol in ('admin','tecnico')),
  created_at timestamptz default now()
);

-- Inventario de equipos
create table if not exists equipos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas(id) on delete cascade,
  tipo_equipo text,
  nombre_red text,
  sitio text,
  responsable text,
  referencia text,
  serial text,
  procesador text,
  memoria_ram text,
  tipo_memoria text,
  disco_duro text,
  tipo_disco text,
  licencia_so text,
  tipo_licencia text,
  comentarios text,
  registrado_por text,
  created_at timestamptz default now()
);

-- Contraseñas / credenciales administrativas por empresa (visibles para
-- cualquier usuario logueado — técnicos incluidos).
create table if not exists credenciales (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas(id) on delete cascade,
  servicio text not null,   -- ej: "Correo administrativo", "Router principal", "cPanel"
  usuario text,
  password text,
  notas text,
  created_at timestamptz default now()
);

-- Contraseñas PERSONALES: cada usuario tiene las suyas, privadas —
-- nadie más las ve, ni siquiera el admin.
create table if not exists credenciales_personales (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  servicio text not null,
  usuario text,
  password text,
  notas text,
  created_at timestamptz default now()
);

-- ------------------------------------------------------------
-- Seguridad (Row Level Security): solo usuarios que iniciaron
-- sesión pueden leer/escribir, y solo el ADMIN puede ver o tocar
-- las contraseñas.
-- ------------------------------------------------------------

alter table empresas enable row level security;
alter table usuarios_perfil enable row level security;
alter table equipos enable row level security;
alter table credenciales enable row level security;
alter table credenciales_personales enable row level security;

create or replace function is_admin() returns boolean as $$
  select exists (
    select 1 from usuarios_perfil where id = auth.uid() and rol = 'admin'
  );
$$ language sql security definer;

-- Empresas: cualquier usuario logueado puede ver la lista;
-- solo el admin agrega/edita/borra empresas.
drop policy if exists empresas_select on empresas;
create policy empresas_select on empresas for select
  using (auth.role() = 'authenticated');

drop policy if exists empresas_write on empresas;
create policy empresas_write on empresas for all
  using (is_admin()) with check (is_admin());

-- Perfil: cada quien ve (y edita) su propio perfil; el admin ve todos.
drop policy if exists perfil_select on usuarios_perfil;
create policy perfil_select on usuarios_perfil for select
  using (auth.uid() = id or is_admin());

drop policy if exists perfil_update on usuarios_perfil;
create policy perfil_update on usuarios_perfil for update
  using (auth.uid() = id);

-- Equipos: cualquier usuario logueado puede ver, agregar y editar
-- (corregir datos del inventario); solo el admin puede borrar.
drop policy if exists equipos_select on equipos;
create policy equipos_select on equipos for select
  using (auth.role() = 'authenticated');

drop policy if exists equipos_insert on equipos;
create policy equipos_insert on equipos for insert
  with check (auth.role() = 'authenticated');

drop policy if exists equipos_update on equipos;
create policy equipos_update on equipos for update
  using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');

drop policy if exists equipos_delete on equipos;
create policy equipos_delete on equipos for delete
  using (is_admin());

-- Credenciales de empresas: cualquier usuario logueado puede ver,
-- agregar y editar (correo, routers, etc. de los clientes); solo el
-- admin borra.
drop policy if exists credenciales_all on credenciales;
drop policy if exists credenciales_select on credenciales;
drop policy if exists credenciales_insert on credenciales;
drop policy if exists credenciales_update on credenciales;
drop policy if exists credenciales_delete on credenciales;

create policy credenciales_select on credenciales for select
  using (auth.role() = 'authenticated');

create policy credenciales_insert on credenciales for insert
  with check (auth.role() = 'authenticated');

create policy credenciales_update on credenciales for update
  using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');

create policy credenciales_delete on credenciales for delete
  using (is_admin());

-- Credenciales PERSONALES: cada quien ve y administra únicamente las
-- suyas. Ni otros técnicos ni el admin pueden verlas.
drop policy if exists credenciales_personales_all on credenciales_personales;
create policy credenciales_personales_all on credenciales_personales for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ------------------------------------------------------------
-- Cuando alguien inicia sesión por primera vez (usuario creado
-- desde Authentication -> Users), se le crea automáticamente un
-- perfil con rol "tecnico". Tú (el dueño) debes entrar luego a
-- Table Editor -> usuarios_perfil y cambiar tu propia fila a
-- rol = 'admin' para ver las contraseñas.
-- ------------------------------------------------------------

create or replace function public.handle_new_user() returns trigger as $$
begin
  insert into public.usuarios_perfil (id, nombre, rol)
  values (new.id, coalesce(new.raw_user_meta_data->>'nombre', new.email), 'tecnico')
  on conflict (id) do nothing;
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ------------------------------------------------------------
-- Monitoreo MikroTik: routers por empresa, para ver el estado de
-- WAN/LAN en tiempo real desde la pestaña "Monitoreo".
--
-- A propósito esta tabla NO tiene ninguna política de seguridad
-- (RLS activado pero sin policies): así nadie puede leer ni escribir
-- aquí directo desde el navegador, ni siquiera el admin con su sesión
-- normal — incluida la contraseña del router. Solo las Edge Functions
-- (que usan la llave secreta "service_role") pueden tocar esta tabla.
-- ------------------------------------------------------------
create table if not exists mikrotik_routers (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas(id) on delete cascade,
  nombre text not null default 'Router principal',
  host text not null,
  puerto integer not null default 8728,
  usuario text not null,
  password text not null,
  ssl boolean not null default false,
  wan_interface text not null default 'ether1',
  lan_interface text not null default 'bridge',
  created_at timestamptz default now()
);

alter table mikrotik_routers enable row level security;

-- ------------------------------------------------------------
-- Auto-registro de equipos: el admin genera, por empresa, un "token"
-- de instalación desde la pestaña Inventario. Ese token se pega una
-- sola vez en el equipo del cliente (Windows o Mac) y de ahí en
-- adelante el equipo se anota (y se mantiene actualizado) solo en el
-- inventario, sin que haya que digitarlo a mano.
--
-- Igual que con mikrotik_routers: RLS activado pero con política solo
-- para el admin (para poder generarlos/verlos/desactivarlos desde la
-- app) — el equipo del cliente nunca ve ni usa esta tabla directo, le
-- llega el token una sola vez al instalar y de ahí en adelante solo
-- habla con la Edge Function "agente-inventario", que es la única que
-- valida tokens usando la llave "service_role".
-- ------------------------------------------------------------
create table if not exists equipos_tokens (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas(id) on delete cascade,
  token text not null unique,
  activo boolean not null default true,
  creado_por text,
  created_at timestamptz default now()
);

alter table equipos_tokens enable row level security;

drop policy if exists equipos_tokens_admin on equipos_tokens;
create policy equipos_tokens_admin on equipos_tokens for all
  using (is_admin()) with check (is_admin());

-- Columnas nuevas en equipos para distinguir lo agregado a mano de lo
-- que reporta el agente instalado, y saber cuándo fue la última vez
-- que un equipo "se conectó" (para detectar equipos que llevan tiempo
-- sin reportarse).
alter table equipos add column if not exists origen text not null default 'manual' check (origen in ('manual','agente'));
alter table equipos add column if not exists actualizado_en timestamptz;

-- ------------------------------------------------------------
-- Servidores vigilados: equipos con IP fija dentro de la red de una
-- empresa (un servidor de verdad, un NVR, lo que sea) a los que se les
-- hace ping DESDE el router MikroTik de esa empresa — tanto al dar clic
-- en "Verificar ahora" como solo, cada 10 minutos, vía una tarea
-- programada (pg_cron) que llama a la Edge Function "mikrotik-servidores".
-- Igual que con equipos: cualquier usuario logueado puede ver/agregar/
-- editar; solo el admin borra.
-- ------------------------------------------------------------
create table if not exists servidores (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresas(id) on delete cascade,
  nombre text not null,
  ip text not null,
  created_at timestamptz default now()
);

alter table servidores enable row level security;

drop policy if exists servidores_select on servidores;
create policy servidores_select on servidores for select
  using (auth.role() = 'authenticated');

drop policy if exists servidores_insert on servidores;
create policy servidores_insert on servidores for insert
  with check (auth.role() = 'authenticated');

drop policy if exists servidores_update on servidores;
create policy servidores_update on servidores for update
  using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');

drop policy if exists servidores_delete on servidores;
create policy servidores_delete on servidores for delete
  using (is_admin());

-- Último estado conocido de cada servidor. Solo lo escribe la Edge
-- Function (con la llave service_role) — de ahí que no tenga políticas
-- de insert/update/delete: nadie puede tocarla directo desde el navegador.
create table if not exists servidores_estado (
  servidor_id uuid primary key references servidores(id) on delete cascade,
  en_linea boolean,
  latencia_ms integer,
  ultima_verificacion timestamptz default now(),
  cambiado_en timestamptz default now()
);

alter table servidores_estado enable row level security;

drop policy if exists servidores_estado_select on servidores_estado;
create policy servidores_estado_select on servidores_estado for select
  using (auth.role() = 'authenticated');

-- Revisión automática cada 10 minutos: pg_cron llama por HTTP (pg_net)
-- a la Edge Function "mikrotik-servidores" con { accion: "revisar_todo" }.
-- Esto YA se corrió una vez directo en el proyecto (no hace falta
-- repetirlo), se deja aquí solo como referencia de cómo quedó armado:
--
-- create extension if not exists pg_cron with schema cron;
-- create extension if not exists pg_net;
-- grant usage on schema cron to postgres;
-- grant usage on schema net to postgres;
--
-- select cron.schedule(
--   'revisar-servidores-cada-10-min',
--   '*/10 * * * *',
--   $cron$
--   select net.http_post(
--     url := '<URL_DEL_PROYECTO>/functions/v1/mikrotik-servidores',
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'Authorization', 'Bearer <ANON_KEY>', -- la misma que va en config.js, no es secreta
--       'x-verificacion-key', '<VERIFICACION_SECRETO>' -- debe coincidir con el secreto de la Edge Function
--     ),
--     body := jsonb_build_object('accion', 'revisar_todo')
--   );
--   $cron$
-- );
--
-- Para los avisos por WhatsApp cuando un servidor cambia de estado, la
-- función "mikrotik-servidores" necesita estas variables de entorno
-- (Supabase -> Edge Functions -> Secrets) — mientras no existan, el
-- aviso simplemente se omite y todo lo demás sigue funcionando igual:
--   VERIFICACION_SECRETO       -> el mismo valor que va en el header
--                                 "x-verificacion-key" de la tarea de arriba.
--   N8N_ALERTA_WEBHOOK_URL     -> URL de un Webhook nuevo en n8n, dedicado
--                                 a esta alerta (-> nodo HTTP Request que
--                                 llame al endpoint /enviar del wpp-bridge).
--   ALERTA_WHATSAPP_NUMERO     -> el número de WhatsApp que debe recibir
--                                 el aviso, ej: "573001234567".

-- ============================================================
-- Unir equipos repetidos (mismo serial). Solo administradores.
-- El que se queda se completa con los datos que le falten y recibe
-- los reportes, pendientes e historial de los repetidos; luego se
-- borran los repetidos. (dic 2026)
-- ============================================================
create or replace function public.unir_equipos(p_principal uuid, p_otros uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare p jsonb; o record; k text; n int;
begin
  if not public.is_admin() then raise exception 'Solo un administrador puede unir equipos repetidos'; end if;
  select to_jsonb(e) into p from public.equipos e where e.id = p_principal;
  if p is null then raise exception 'El equipo principal ya no existe'; end if;
  for o in select to_jsonb(e) j from public.equipos e
           where e.id = any(p_otros) and e.id <> p_principal and e.empresa_id = (p->>'empresa_id')::uuid
           order by coalesce(e.actualizado_en, e.created_at) desc loop
    for k in select jsonb_object_keys(o.j) loop
      continue when k in ('id','empresa_id','created_at','inactivo','inactivo_motivo','inactivo_en','password_admin');
      if (p->k is null or jsonb_typeof(p->k) = 'null' or p->>k = '' or p->k = 'false'::jsonb)
         and not (o.j->k is null or jsonb_typeof(o.j->k) = 'null' or o.j->>k = '' or o.j->k = 'false'::jsonb) then
        p := jsonb_set(p, array[k], o.j->k);
      end if;
    end loop;
    if o.j->>'origen' = 'agente' then p := jsonb_set(p, '{origen}', '"agente"'); end if;
  end loop;
  update public.equipos e set
    tipo_equipo = r.tipo_equipo, nombre_red = r.nombre_red, sitio = r.sitio, responsable = r.responsable, referencia = r.referencia,
    serial = r.serial, procesador = r.procesador, memoria_ram = r.memoria_ram, tipo_memoria = r.tipo_memoria, disco_duro = r.disco_duro,
    tipo_disco = r.tipo_disco, licencia_so = r.licencia_so, tipo_licencia = r.tipo_licencia, comentarios = r.comentarios,
    registrado_por = r.registrado_por, origen = r.origen, actualizado_en = r.actualizado_en, disco_libre_pct = r.disco_libre_pct,
    es_renting = r.es_renting, codigo_renting = r.codigo_renting, ip_local = r.ip_local, usuario_sesion = r.usuario_sesion,
    ultimo_reinicio = r.ultimo_reinicio, windows_activado = r.windows_activado, antivirus_estado = r.antivirus_estado,
    renting_inicio = r.renting_inicio, renting_fin = r.renting_fin, renting_proveedor = r.renting_proveedor, usuario_admin = r.usuario_admin,
    seguridad = r.seguridad, seguridad_nivel = r.seguridad_nivel, seguridad_actualizado_en = r.seguridad_actualizado_en,
    rendimiento = r.rendimiento, agente_version = r.agente_version, es_servidor = r.es_servidor,
    mantenimiento_periodicidad_meses = r.mantenimiento_periodicidad_meses, mantenimiento_proximo = r.mantenimiento_proximo,
    password_admin_cifrada = r.password_admin_cifrada
  from jsonb_populate_record(null::public.equipos, p) r
  where e.id = p_principal;
  update public.reportes_trabajo set equipo_id = p_principal where equipo_id = any(p_otros) and equipo_id <> p_principal;
  update public.pendientes set equipo_id = p_principal where equipo_id = any(p_otros) and equipo_id <> p_principal;
  update public.equipos_historial set equipo_id = p_principal where equipo_id = any(p_otros) and equipo_id <> p_principal;
  update public.mantenimientos_historial set equipo_id = p_principal where equipo_id = any(p_otros) and equipo_id <> p_principal;
  delete from public.equipos e where e.id = any(p_otros) and e.id <> p_principal and e.empresa_id = (p->>'empresa_id')::uuid;
  get diagnostics n = row_count;
  perform public.auditar('unir_equipos', 'equipos', p_principal::text, jsonb_build_object('borrados', n, 'ids', to_jsonb(p_otros)));
  return n;
end $$;
revoke execute on function public.unir_equipos(uuid, uuid[]) from public, anon;
grant execute on function public.unir_equipos(uuid, uuid[]) to authenticated;
