-- Usuario Admin por equipo y carpeta del agente cerrada. Se prende por empresa.
alter table public.empresas
  add column agente_proteger boolean not null default false,
  add column admin_auto boolean not null default false;
alter table public.equipos
  add column carpeta_protegida boolean,
  add column admin_estado text check (admin_estado in ('creado','ya_existia','dominio','error')),
  add column admin_en timestamptz,
  add column admin_detalle text;
