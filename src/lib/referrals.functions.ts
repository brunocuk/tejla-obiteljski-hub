import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Program preporuka: klijent dobiva SAMO brojeve i svoj kod/link. Redovi
 * referrals tablice nikad ne idu klijentu (otkrivali bi tko je dosao preko
 * cijeg linka); zato RLS na referrals nema klijentskih prava, a ovo je
 * jedini put do podataka.
 */
export const getReferralOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { referralOverview } = await import("@/lib/billing/referrals.server");
    return referralOverview(context.userId);
  });
