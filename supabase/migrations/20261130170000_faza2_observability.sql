-- Faza 2: observability (nalaz S7 iz Faze 0, "nula observabilityja").
-- Dva mala service_role-only spremnika:
--   cron_heartbeats: svaki cron hook upise redak SAMO kad uspije; watchdog
--     dize uzbunu kad svjezeg uspjeha nema (time hvata i rusenja usred posla
--     i smrt samog pg_crona, jer ga izvana provjerava Vercel cron s landinga)
--   app_errors: serverske greske (scope + poruka + status), BEZ osobnih
--     podataka; watchdog ih sumira u dnevni pregled i brise starije od 30 dana

create table public.cron_heartbeats (
  name text primary key,
  last_ok_at timestamptz not null default now(),
  last_result jsonb,
  updated_at timestamptz not null default now()
);
grant all on public.cron_heartbeats to service_role;
alter table public.cron_heartbeats enable row level security;

create table public.app_errors (
  id uuid primary key default gen_random_uuid(),
  scope text not null,
  message text not null,
  status integer,
  created_at timestamptz not null default now()
);
create index app_errors_created_at on public.app_errors (created_at);
grant all on public.app_errors to service_role;
alter table public.app_errors enable row level security;
