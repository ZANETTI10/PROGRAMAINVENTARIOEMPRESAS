-- Última revisión de seguridad de cada MikroTik. Describe por dónde se podría
-- entrar a cada cliente: solo la leen administradores, solo la escribe la función.
create table public.mikrotik_revisiones (
  router_id uuid primary key references public.mikrotik_routers(id) on delete cascade,
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  hecho_en timestamptz not null default now(),
  conectado boolean not null,
  nivel text check (nivel in ('critico','alto','medio','ok')),
  hallazgos jsonb not null default '[]',
  resumen jsonb not null default '{}',
  error text
);
create index mikrotik_revisiones_empresa_idx on public.mikrotik_revisiones (empresa_id);
alter table public.mikrotik_revisiones enable row level security;
revoke all on public.mikrotik_revisiones from anon, authenticated;
grant select on public.mikrotik_revisiones to authenticated;
create policy revisiones_solo_admin on public.mikrotik_revisiones for select to authenticated using ((select is_admin()));
