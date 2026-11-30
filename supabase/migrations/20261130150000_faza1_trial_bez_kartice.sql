-- Faza 1: "14 dana besplatno, bez kartice" (Matejin cjenik, 30.11.2026.).
-- Trial je APP-SIDE, ne Stripe: obitelj ima pristup unutar probnog razdoblja
-- od trenutka kreiranja obitelji, a postojece obitelji (beta) dobivaju
-- razdoblje od trenutka UKLJUCENJA naplate (enforced_at), pa lansiranje
-- nikoga ne zakljucava isti dan. Kartica se ne trazi; Stripe ulazi u igru
-- tek kupnjom. Backend ostaje autoritativan (ista funkcija family_has_access
-- koju koriste RLS, gateovi i AI endpointi).

alter table public.billing_settings
  add column trial_days integer not null default 14 check (trial_days >= 0),
  add column enforced_at timestamptz;

-- Ukljucenje naplate automatski biljezi trenutak (false -> true), da se
-- enforced_at ne moze zaboraviti; izricito postavljen enforced_at se postuje.
create or replace function public.billing_settings_stamp_enforced_at()
returns trigger
language plpgsql
as $$
begin
  if new.enforced and not old.enforced and new.enforced_at is null then
    new.enforced_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.billing_settings_stamp_enforced_at() from public;

create trigger billing_settings_enforced_at
  before update on public.billing_settings
  for each row execute function public.billing_settings_stamp_enforced_at();

-- Pristup: aktivna pretplata (kao dosad) ILI probno razdoblje.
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
