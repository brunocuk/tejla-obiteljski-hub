-- Uz istek pozivnica (20261207120000) uoceno: stara verzija
-- accept_family_invitation() BEZ argumenta (iz 20260824201725) jos postoji
-- s EXECUTE za authenticated, a nema ni provjeru isteka ni prijenos dobne
-- skupine, pa zaobilazi novi guard. Nova verzija (uuid DEFAULT NULL)
-- pokriva i poziv bez argumenta; klijent ionako zove s parametrom.
drop function if exists public.accept_family_invitation();
