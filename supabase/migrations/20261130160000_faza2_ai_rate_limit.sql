-- Faza 2: rate limiting AI endpointa (visoki nalaz V1 iz Faze 0).
-- Dnevni limit unosa po korisniku; brojac zivi u bazi jer je hosting
-- serverless (in-memory brojaci ne vrijede preko instanci). Dan se racuna
-- po Europe/Zagreb da "pokusaj sutra" znaci lokalnu ponoc. Limit (broj)
-- zivi u env varijabli na serveru (AI_DAILY_LIMIT), ne ovdje: usporedbu
-- radi server, baza samo atomarno broji.

create table public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
grant all on public.ai_usage to service_role;
alter table public.ai_usage enable row level security;

-- Atomarni brojac: uveca i vrati novi broj za danasnji (Zagreb) dan.
-- Namjerno broji i pokusaje iznad limita (vidi se opseg pokusaja u podacima).
create or replace function public.consume_ai_quota(_user_id uuid)
returns integer
language sql
security definer
set search_path = public
as $$
  insert into public.ai_usage (user_id, day, count)
  values (_user_id, (now() at time zone 'Europe/Zagreb')::date, 1)
  on conflict (user_id, day)
  do update set count = ai_usage.count + 1, updated_at = now()
  returning count
$$;
revoke all on function public.consume_ai_quota(uuid) from public;
grant execute on function public.consume_ai_quota(uuid) to service_role;
