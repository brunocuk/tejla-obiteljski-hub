-- 30 dana uvida nakon isteka pristupa (Matejin zahtjev za naplatu 2.1.;
-- "jos 30 dana mogu pregledavati postojece obveze"). Nakon sto obitelj
-- izgubi pristup (istekla pretplata ili probno razdoblje), clanovi jos
-- review_days dana mogu OTVARATI aplikaciju u nacinu uvida: pregled
-- postojecih obveza radi, novi unosi ne (postojeci RESTRICTIVE INSERT
-- policy preko family_has_access to vec garantira na razini baze).
-- Nakon isteka uvida ostaje puni paywall ekran; podaci se ne brisu
-- (brisanje ide tek po pravilu neaktivnih racuna, 12 mj bez prijave).

ALTER TABLE public.billing_settings
  ADD COLUMN review_days integer NOT NULL DEFAULT 30 CHECK (review_days >= 0);

-- Do kada traje uvid za obitelj: NULL dok pristup postoji (ili obitelj ne
-- postoji), inace kraj pristupa + review_days. Kraj pristupa je najkasniji
-- od: kraja probnog razdoblja i kraja pristupa iz pretplate (past_due
-- ukljucuje 7 dana pocheka, kao u family_has_access). GREATEST u Postgresu
-- ignorira NULL argumente, pa obitelj bez retka pretplate dobiva samo
-- probni rok.
CREATE OR REPLACE FUNCTION public.family_review_until(_family_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN public.family_has_access(_family_id) THEN NULL
    ELSE (
      SELECT greatest(
        (
          SELECT greatest(f.created_at, coalesce(bs.enforced_at, f.created_at))
                 + make_interval(days => bs.trial_days)
          FROM public.families f
          CROSS JOIN public.billing_settings bs
          WHERE f.id = _family_id
        ),
        (
          SELECT coalesce(fs.current_period_end, 'epoch'::timestamptz)
                 + CASE WHEN fs.status = 'past_due' THEN interval '7 days' ELSE interval '0' END
          FROM public.family_subscriptions fs
          WHERE fs.family_id = _family_id
        )
      ) + (SELECT make_interval(days => bs.review_days) FROM public.billing_settings bs)
    )
  END
$$;
REVOKE ALL ON FUNCTION public.family_review_until(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.family_review_until(uuid) TO authenticated, service_role;
