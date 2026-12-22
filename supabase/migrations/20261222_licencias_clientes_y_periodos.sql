-- Licencias de clientes que no están en Empresas, factura de origen y periodo en meses.
alter table public.licencias
  alter column empresa_id drop not null,
  add column cliente_nombre text check (char_length(btrim(cliente_nombre)) between 1 and 120),
  add column factura text check (char_length(factura) <= 40),
  add column meses integer not null default 12 check (meses between 1 and 60),
  add constraint licencias_cliente_check check (empresa_id is not null or cliente_nombre is not null);
-- licencia_renovar() corre "meses" en vez de un año fijo y licencias_avisar()
-- usa left join con empresas: ver la definición vigente en la base.
