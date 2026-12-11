-- Neaktivni racuni (Matejina odluka, 11.12.2026.): racun bez aktivnog
-- pristupa obiteljskom prostoru i bez prijave 12 mjeseci brise se, uz
-- e-mail upozorenje 30 dana unaprijed. Ova migracija daje tri dijela:
--   1. purge_account_data(_uid, ...): logika brisanja podataka racuna
--      izvucena iz delete_my_account da je moze zvati i service_role za
--      tudji racun (delete_my_account postaje tanki wrapper, tijelo je
--      1:1 iz 20260824112519 uz dvije prilagodbe: _uid je parametar, a
--      e-adresa se cita iz auth.users umjesto iz auth.jwt()). Novo:
--      _auto_transfer za automatizirano brisanje prebacuje vlasnistvo
--      prostora na najstariju drugu odraslu osobu.
--   2. inactive_account_candidates(): kandidati za brisanje (zadnja
--      aktivnost = prijava ILI osvjezenje zive sesije; "bez aktivnog
--      pristupa" = nijedan njihov prostor nema family_has_access, sto
--      dok enforcement nije ukljucen stiti SVE racune).
--   3. inactive_account_notices: evidencija poslanih upozorenja s rokom
--      brisanja (30 dana od maila).

-- 1a. Zajednicka logika brisanja podataka racuna
CREATE OR REPLACE FUNCTION public.purge_account_data(
  _uid uuid,
  _new_owner_user_id uuid DEFAULT NULL::uuid,
  _auto_transfer boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _family uuid;
  _is_owner boolean := false;
  _others int := 0;
  _member uuid;
  _family_deleted boolean := false;
  _solo_deleted int := 0;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Nedostaje korisnik.';
  END IF;

  PERFORM set_config('tejla.account_deletion', '1', true);

  INSERT INTO public.account_deletion_requests (user_id, status)
  VALUES (_uid, 'pending')
  ON CONFLICT (user_id) DO UPDATE SET status = 'pending', updated_at = now();

  SELECT family_id, role = 'owner' INTO _family, _is_owner
  FROM public.family_users WHERE user_id = _uid LIMIT 1;

  IF _family IS NOT NULL THEN
    SELECT count(*) INTO _others FROM public.family_users
    WHERE family_id = _family AND user_id <> _uid;

    IF coalesce(_is_owner, false) AND _others > 0 THEN
      IF _auto_transfer AND (_new_owner_user_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.family_users
        WHERE family_id = _family AND user_id = _new_owner_user_id
          AND user_id <> _uid AND role IN ('owner', 'parent')
      )) THEN
        SELECT user_id INTO _new_owner_user_id
        FROM public.family_users
        WHERE family_id = _family AND user_id <> _uid AND role IN ('owner', 'parent')
        ORDER BY created_at NULLS LAST, user_id
        LIMIT 1;
      END IF;

      IF _new_owner_user_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.family_users
        WHERE family_id = _family AND user_id = _new_owner_user_id
          AND user_id <> _uid AND role IN ('owner', 'parent')
      ) THEN
        RAISE EXCEPTION 'Prije brisanja odaberi drugu odraslu osobu koja preuzima obiteljski prostor.';
      END IF;

      UPDATE public.family_users SET role = 'owner'
      WHERE family_id = _family AND user_id = _new_owner_user_id;
    END IF;

    SELECT id INTO _member FROM public.family_members
    WHERE family_id = _family AND linked_user_id = _uid LIMIT 1;

    IF _others = 0 THEN
      DELETE FROM public.notification_events WHERE family_id = _family;
      DELETE FROM public.event_reminders r USING public.family_events e
        WHERE e.id = r.event_id AND e.family_id = _family;
      DELETE FROM public.family_events WHERE family_id = _family;
      DELETE FROM public.member_visibility WHERE family_id = _family;
      DELETE FROM public.family_invitations WHERE family_id = _family;
      DELETE FROM public.family_members WHERE family_id = _family;
      DELETE FROM public.family_users WHERE family_id = _family;
      DELETE FROM public.families WHERE id = _family;
      _family_deleted := true;
    ELSE
      -- Solo events/tasks (past and future) die with the account. Must run
      -- BEFORE future event_members are unlinked, otherwise a solo future
      -- event would look like an event with no participants at all.
      WITH solo AS (
        SELECT e.id
        FROM public.family_events e
        WHERE e.family_id = _family
          AND (
            (
              _member IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM public.event_members em
                WHERE em.event_id = e.id AND em.family_member_id = _member
              )
              AND NOT EXISTS (
                SELECT 1 FROM public.event_members em2
                WHERE em2.event_id = e.id
                  AND em2.family_member_id IS DISTINCT FROM _member
              )
            )
            OR (
              e.created_by = _uid
              AND NOT EXISTS (
                SELECT 1 FROM public.event_members em3 WHERE em3.event_id = e.id
              )
            )
          )
      ), notif AS (
        DELETE FROM public.notification_events n
        USING solo
        WHERE n.subject_id = solo.id AND n.subject_type IN ('event', 'task')
        RETURNING 1
      ), removed AS (
        DELETE FROM public.family_events e
        USING solo
        WHERE e.id = solo.id
        RETURNING 1
      )
      SELECT count(*) INTO _solo_deleted FROM removed;

      IF _member IS NOT NULL THEN
        DELETE FROM public.event_members em USING public.family_events e
          WHERE e.id = em.event_id AND em.family_member_id = _member
            AND e.family_id = _family AND (e.date IS NULL OR e.date >= current_date);

        DELETE FROM public.member_visibility WHERE family_member_id = _member;

        UPDATE public.family_members
          SET name = 'Bivši član', linked_user_id = NULL, archived_at = now()
          WHERE id = _member;
      END IF;

      UPDATE public.event_reminders r SET cancelled_at = now()
      FROM public.family_events e
      WHERE e.id = r.event_id AND e.family_id = _family
        AND r.cancelled_at IS NULL AND r.sent_at IS NULL AND r.remind_at > now()
        AND r.recipient_user_ids = ARRAY[_uid]::uuid[];

      UPDATE public.event_reminders r
        SET recipient_user_ids = array_remove(r.recipient_user_ids, _uid)
      FROM public.family_events e
      WHERE e.id = r.event_id AND e.family_id = _family AND _uid = ANY(r.recipient_user_ids);

      UPDATE public.family_invitations SET status = 'cancelled'
      WHERE family_id = _family AND status = 'pending'
        AND (invited_by = _uid OR family_member_id = _member);

      DELETE FROM public.notification_events WHERE family_id = _family AND user_id = _uid;
      DELETE FROM public.family_users WHERE family_id = _family AND user_id = _uid;
    END IF;
  END IF;

  DELETE FROM public.notification_events WHERE user_id = _uid;
  DELETE FROM public.push_subscriptions WHERE user_id = _uid;
  DELETE FROM public.device_push_tokens WHERE user_id = _uid;
  DELETE FROM public.app_admins WHERE user_id = _uid;
  UPDATE public.family_invitations SET status = 'cancelled'
    WHERE status = 'pending' AND lower(email) = (
      SELECT lower(u.email) FROM auth.users u WHERE u.id = _uid
    );
  DELETE FROM public.profiles WHERE id = _uid;

  UPDATE public.account_deletion_requests
    SET status = 'data_cleared', data_cleared_at = now(), updated_at = now()
    WHERE user_id = _uid;

  RETURN jsonb_build_object(
    'family_deleted', _family_deleted,
    'solo_events_deleted', _solo_deleted,
    'user_id', _uid
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.purge_account_data(uuid, uuid, boolean) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.purge_account_data(uuid, uuid, boolean) TO service_role;

-- 1b. delete_my_account postaje tanki wrapper (isti potpis i ponasanje)
CREATE OR REPLACE FUNCTION public.delete_my_account(_new_owner_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Nisi prijavljen.';
  END IF;
  RETURN public.purge_account_data(_uid, _new_owner_user_id, false);
END;
$function$;

-- 2. Kandidati za brisanje zbog neaktivnosti. Zadnja aktivnost je najkasnije
-- od: zadnje prijave, zadnjeg osvjezenja zive sesije (PWA korisnici se
-- rijetko ponovno prijavljuju, ali im se sesija osvjezava pri koristenju)
-- i nastanka racuna. plpgsql namjerno (validacija auth.sessions stupaca tek
-- pri izvodjenju).
CREATE OR REPLACE FUNCTION public.inactive_account_candidates(_inactive_months int DEFAULT 12)
 RETURNS TABLE (user_id uuid, email text, last_activity timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  SELECT a.id, a.email, a.last_activity
  FROM (
    SELECT u.id,
           u.email::text AS email,
           greatest(
             coalesce(u.last_sign_in_at, u.created_at),
             u.created_at,
             coalesce(
               (SELECT max(s.refreshed_at) FROM auth.sessions s WHERE s.user_id = u.id),
               '-infinity'::timestamptz
             )
           ) AS last_activity
    FROM auth.users u
    WHERE u.deleted_at IS NULL
  ) a
  WHERE a.last_activity < now() - make_interval(months => _inactive_months)
    AND NOT EXISTS (
      SELECT 1 FROM public.family_users fu
      WHERE fu.user_id = a.id AND public.family_has_access(fu.family_id)
    );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.inactive_account_candidates(int) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.inactive_account_candidates(int) TO service_role;

-- 3. Evidencija poslanih upozorenja (30 dana prije brisanja). Brise se
-- kaskadno s racunom; dokaz samog brisanja ostaje u
-- account_deletion_requests (user_id se tamo anonimizira).
CREATE TABLE public.inactive_account_notices (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  warned_at timestamptz NOT NULL DEFAULT now(),
  delete_after timestamptz NOT NULL
);

ALTER TABLE public.inactive_account_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inactive_account_notices FROM anon, authenticated, public;
GRANT ALL ON public.inactive_account_notices TO service_role;
