-- Lifecycle mailovi (Matejini konacni predlosci, 14.12.2026.): evidencija
-- poslanih mailova zivotnog ciklusa po obitelji, da cron krugovi salju
-- tocno jednom. Kind za pocetak 'trial-welcome' (predlozak br. 7,
-- dobrodoslica na pocetku probe); isti mehanizam kasnije nosi i
-- 'trial-ending' (br. 8), 'access-expired' (br. 9) i 'review-ending'
-- (br. 10); kind je slobodan tekst pa ciklicki mailovi mogu nositi i
-- oznaku razdoblja. Pise iskljucivo service_role.
CREATE TABLE public.lifecycle_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  kind text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (family_id, kind)
);

ALTER TABLE public.lifecycle_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lifecycle_emails FROM anon, authenticated, public;
GRANT ALL ON public.lifecycle_emails TO service_role;
