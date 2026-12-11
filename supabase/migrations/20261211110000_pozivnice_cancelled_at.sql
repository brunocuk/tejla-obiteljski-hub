-- Opoziv pozivnice dobiva vremenski zapis (Matejina potvrda rokova,
-- 11.12.2026.): "neiskoristene i opozvane pozivnice brisu se 90 dana nakon
-- isteka ili opoziva". Dosad se opozvana pozivnica brisala 90 dana nakon
-- ISTEKA (opoziv se nije biljezio), sto je kod ranog opoziva produljivalo
-- cuvanje e-adrese do 14 dana. cancelled_at postavlja trigger pri svakom
-- prijelazu u status 'cancelled' (neovisno o putu: server fn ili vlasnikov
-- update kroz PostgREST), watchdog cisti po njemu.

ALTER TABLE public.family_invitations
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

CREATE OR REPLACE FUNCTION public.set_invitation_cancelled_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' THEN
    NEW.cancelled_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invitation_cancelled_at ON public.family_invitations;
CREATE TRIGGER trg_invitation_cancelled_at
  BEFORE UPDATE ON public.family_invitations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_invitation_cancelled_at();

-- Backfill za postojece opozvane: stvarni trenutak opoziva nije zabiljezen,
-- pa se uzima raniji od (istek, sada) kao najbliza procjena koja ne
-- produljuje cuvanje.
UPDATE public.family_invitations
SET cancelled_at = least(expires_at, now())
WHERE status = 'cancelled' AND cancelled_at IS NULL;
