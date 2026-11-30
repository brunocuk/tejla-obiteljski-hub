-- Faza 3: FIRA automatski racuni. Prosirenje invoice_jobs reda prema
-- potvrdjenom workflowu racunovodje (Ivana Markovic, 27.11.2026.):
--   * racun NAKON uspjesne naplate, jedna naplata = jedan racun
--   * povrat (i djelomicni): NIKAD ispravak, nego storno + novi ispravan
--     racun za zadrzani iznos -> nova vrsta posla 'reissue'
--   * klauzula cl. 90. st. 1. Zakona o PDV-u (mali porezni obveznik)
-- Webhook sada uz naplatu sprema i podatke potrebne za izdavanje (kupac,
-- razdoblje, interval, drzava za OSS prag), pa obrada ne ovisi o Stripe API-ju.

alter table public.invoice_jobs drop constraint invoice_jobs_kind_check;
alter table public.invoice_jobs add constraint invoice_jobs_kind_check
  check (kind in ('invoice','storno','reissue'));

-- Djelomicni povrat radi tocno jedan novi racun po refundu.
create unique index invoice_jobs_reissue_once
  on public.invoice_jobs (stripe_refund_id) where kind = 'reissue';

alter table public.invoice_jobs
  add column customer_name text,
  add column customer_country text,
  add column period_start timestamptz,
  add column period_end timestamptz,
  add column plan_interval text check (plan_interval in ('month','year')),
  add column fira_invoice_number text,
  add column fira_jir text;
