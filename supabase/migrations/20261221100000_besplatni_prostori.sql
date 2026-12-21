-- Besplatni (comp) prostori: Matejina obitelj i testni prostori koriste
-- Tejlu bez naplate (njen zahtjev 21.12.2026.). Oznaka se dodjeljuje rucno
-- (service_role / SQL), nema UI-ja za upravljanje. family_has_access ostaje
-- jedini autoritet za pristup, pa oznaka automatski pokriva RLS, gateove,
-- AI endpointe i family_review_until (comp obitelj nikad ne ulazi u uvid
-- ni paywall). Retci se NE seedaju ovdje: family_id je produkcijski podatak.

create table public.complimentary_families (
  family_id uuid primary key references public.families(id) on delete cascade,
  note text,
  created_at timestamptz not null default now()
);

alter table public.complimentary_families enable row level security;

-- Clanovi vide oznaku svoje obitelji (kartica pretplate pokazuje
-- "Besplatan pristup" umjesto poziva na kupnju); mijenja je samo service_role.
create policy "Members can read own comp flag"
  on public.complimentary_families
  for select
  using (public.is_family_member(family_id));

grant select on public.complimentary_families to authenticated;
grant all on public.complimentary_families to service_role;

-- Pristup: comp oznaka ILI aktivna pretplata ILI probno razdoblje
-- (tijelo iz 20261130150000, dodan samo comp uvjet).
create or replace function public.family_has_access(_family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    not public.billing_enforced()
    or exists (
      select 1 from public.complimentary_families
      where family_id = _family_id
    )
    or exists (
      select 1 from public.family_subscriptions
      where family_id = _family_id
        and (
          status in ('trialing','active')
          or (status = 'past_due'
              and coalesce(current_period_end, 'epoch'::timestamptz) > now() - interval '7 days')
          or (status = 'canceled'
              and coalesce(current_period_end, 'epoch'::timestamptz) > now())
        )
    )
    or exists (
      select 1
      from public.families f
      cross join public.billing_settings bs
      where f.id = _family_id
        and now() < greatest(f.created_at, coalesce(bs.enforced_at, f.created_at))
                    + make_interval(days => bs.trial_days)
    )
$$;
