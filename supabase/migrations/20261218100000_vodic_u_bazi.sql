-- Matejin zahtjev (mail 18.12.2026.): uvodni vodic se prikazuje pri prvoj
-- aktivaciji racuna, a korisnici koji odaberu "Samo nuzno" (bez privole za
-- lokalnu pohranu) ne smiju ga dobivati ponovno pri svakoj prijavi. Zato
-- zavrsetak vodica zivi uz RACUN (ova tablica), a localStorage zapis ostaje
-- samo kao brzi put uz privolu za svrhu "postavke" (u skladu s objavljenom
-- Obavijesti o kolacicima i pohrani: "na uredjaju se ne pamti zavrsetak
-- uvodnog vodica" kod "Samo nuzno").
-- Korisnik pise iskljucivo vlastiti red (RLS + check), vrijednosti su
-- ogranicene na done/skipped; brisanjem racuna red nestaje kaskadom.
create table public.onboarding_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null check (status in ('done', 'skipped')),
  updated_at timestamptz not null default now()
);

grant select, insert, update on public.onboarding_progress to authenticated;
grant all on public.onboarding_progress to service_role;
alter table public.onboarding_progress enable row level security;

create policy "Users can view their own onboarding progress"
  on public.onboarding_progress for select to authenticated
  using (user_id = auth.uid());

create policy "Users can record their own onboarding progress"
  on public.onboarding_progress for insert to authenticated
  with check (user_id = auth.uid());

create policy "Users can update their own onboarding progress"
  on public.onboarding_progress for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
