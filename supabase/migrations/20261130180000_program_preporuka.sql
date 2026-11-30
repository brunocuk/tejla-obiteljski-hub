-- Program preporuka (Matejin zahtjev 30.11.2026.): svaki korisnik ima svoj
-- kod/link; nova osoba koja se registrira kroz link, kupi pretplatu i zavrsi
-- 30 dana placenog koristenja donosi preporucitelju kredit (default 1 EUR).
-- Kredit zivi kao Stripe customer balance (Stripe ga sam odbija od sljedece
-- naplate i prenosi ostatak; isplata u novcu ne postoji), pa baza cuva samo
-- pracenje preporuka, ne i stanje kredita.

-- 1) Kod po korisniku. Klijent smije citati SVOJ kod; generira ga server.
create table public.referral_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now()
);
grant select on public.referral_codes to authenticated;
grant all on public.referral_codes to service_role;
alter table public.referral_codes enable row level security;
create policy "Users can read their own referral code"
  on public.referral_codes for select to authenticated
  using (user_id = auth.uid());

-- 2) Preporuke. NAMJERNO bez klijentskih prava: red otkriva TKO je dosao
-- preko cijeg linka (osobni podatak), pa klijent dobiva samo brojeve kroz
-- server funkciju. jedan referred_user = najvise jedna preporuka.
create table public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references auth.users(id) on delete cascade,
  referred_user_id uuid not null unique references auth.users(id) on delete cascade,
  code text not null,
  status text not null default 'registered' check (status in ('registered','paid','credited','void')),
  registered_at timestamptz not null default now(),
  first_paid_at timestamptz,
  credited_at timestamptz,
  reward_cents integer,
  updated_at timestamptz not null default now(),
  check (referrer_user_id <> referred_user_id)
);
create index referrals_referrer_idx on public.referrals (referrer_user_id);
create index referrals_status_idx on public.referrals (status);
grant all on public.referrals to service_role;
alter table public.referrals enable row level security;

-- 3) Iznos nagrade: administrativno promjenjiv bez deploya (promocije).
alter table public.billing_settings
  add column referral_reward_cents integer not null default 100 check (referral_reward_cents >= 0);

-- 4) Prva uspjesna naplata obitelji: sidro za pravilo "30 dana placenog
-- koristenja". Postavlja ga webhook kod prvog invoice.payment_succeeded.
alter table public.family_subscriptions
  add column first_paid_at timestamptz;
