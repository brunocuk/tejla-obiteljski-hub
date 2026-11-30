import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Dnevni limit AI unosa po korisniku (Faza 2, nalaz V1 iz Faze 0): brana
 * protiv troska i zlouporabe Azure poziva. Broji se u bazi (serverless!),
 * dan po Europe/Zagreb. Limit dolazi iz AI_DAILY_LIMIT (default 25;
 * Matejin konacni broj se mijenja env varijablom, bez deploya koda).
 * AI_DAILY_LIMIT=0 iskljucuje limit. Svaka greska provjere je fail-open:
 * kvar brojaca ne smije srusiti AI unos.
 */

export const AI_LIMIT_MESSAGE =
  "Dnevni broj AI unosa je iskorišten. Novi unosi dostupni su od sutra.";

export function aiDailyLimit(): number {
  const raw = process.env["AI_DAILY_LIMIT"];
  if (raw === undefined || raw === "") return 25;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 25;
}

/** True = smije dalje; false = limit potrosen (429 na endpointu). */
export async function consumeAiQuota(userId: string): Promise<boolean> {
  const limit = aiDailyLimit();
  if (limit === 0) return true;
  try {
    const { data, error } = await supabaseAdmin.rpc("consume_ai_quota", { _user_id: userId });
    if (error) {
      console.error("[ai-limit] QUOTA_RPC_FAILED", error.code);
      return true;
    }
    return typeof data === "number" ? data <= limit : true;
  } catch (err) {
    console.error("[ai-limit] QUOTA_CHECK_FAILED", (err as Error).message);
    return true;
  }
}
