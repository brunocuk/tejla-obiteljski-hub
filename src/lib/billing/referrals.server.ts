import { randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getStripe, stripeConfigured } from "./stripe.server";

/**
 * Program preporuka (30.11.2026.): registracija kroz tudji kod -> red u
 * referrals; kad preporuceni kupi pretplatu i zavrsi 30 dana placenog
 * koristenja, preporucitelj dobiva kredit na Stripe customer balance
 * (negativan balans se sam odbija od sljedece naplate, ostatak se prenosi,
 * isplate u novcu nema). Iznos nagrade: billing_settings.referral_reward_
 * cents (promjenjiv bez deploya, za promocije).
 */

const QUALIFY_AFTER_DAYS = 30;

/* Citki kodovi bez dvosmislenih znakova (bez O/0/I/1/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export function generateReferralCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeReferralCode(raw: unknown): string {
  const code = String(raw ?? "").trim().toUpperCase();
  return /^[A-Z2-9]{6,12}$/.test(code) ? code : "";
}

/** Kod korisnika; kreira ga kod prvog poziva (uz retry na sudar koda). */
export async function ensureReferralCode(userId: string): Promise<string> {
  const { data: existing } = await supabaseAdmin
    .from("referral_codes")
    .select("code")
    .eq("user_id", userId)
    .maybeSingle();
  if (existing?.code) return existing.code;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = generateReferralCode();
    const { error } = await supabaseAdmin.from("referral_codes").insert({ user_id: userId, code });
    if (!error) return code;
    if (error.code === "23505") {
      /* sudar na user_id (paralelni poziv) ili na code (lutrija): procitaj/ponovi */
      const { data: raced } = await supabaseAdmin
        .from("referral_codes")
        .select("code")
        .eq("user_id", userId)
        .maybeSingle();
      if (raced?.code) return raced.code;
      continue;
    }
    throw new Error(`referral_codes insert: ${error.code}`);
  }
  throw new Error("Generiranje koda nije uspjelo.");
}

/**
 * Zapis preporuke pri registraciji. Best-effort: neuspjeh NIKAD ne rusi
 * registraciju. Samopreporuka i dupli zapis se tiho odbacuju.
 */
export async function recordReferral(referredUserId: string, rawCode: unknown): Promise<void> {
  const code = normalizeReferralCode(rawCode);
  if (!code) return;
  try {
    const { data: owner } = await supabaseAdmin
      .from("referral_codes")
      .select("user_id")
      .eq("code", code)
      .maybeSingle();
    if (!owner || owner.user_id === referredUserId) return;
    const { error } = await supabaseAdmin.from("referrals").insert({
      referrer_user_id: owner.user_id,
      referred_user_id: referredUserId,
      code,
    });
    if (error && error.code !== "23505") {
      console.error("[preporuke] RECORD_FAILED", error.code);
    }
  } catch (err) {
    console.error("[preporuke] RECORD_FAILED", (err as Error).message);
  }
}

async function rewardCents(): Promise<number> {
  const { data } = await supabaseAdmin
    .from("billing_settings")
    .select("referral_reward_cents")
    .maybeSingle();
  return data?.referral_reward_cents ?? 100;
}

/** Obitelj ciji je korisnik vlasnik (platitelj), ili null. */
async function ownedFamilyId(userId: string): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from("family_users")
    .select("family_id")
    .eq("user_id", userId)
    .eq("role", "owner")
    .limit(1)
    .maybeSingle();
  return data?.family_id ?? null;
}

/**
 * Stripe customer preporucitelja; po potrebi se kreira odmah (s redom u
 * family_subscriptions, isti oblik kao checkout) da kredit moze sjesti i
 * prije njegove prve kupnje.
 */
async function ensureReferrerCustomer(userId: string): Promise<string | null> {
  const familyId = await ownedFamilyId(userId);
  if (!familyId) return null;

  const { data: row } = await supabaseAdmin
    .from("family_subscriptions")
    .select("stripe_customer_id")
    .eq("family_id", familyId)
    .maybeSingle();
  if (row?.stripe_customer_id) return row.stripe_customer_id;

  const { data: userData } = await supabaseAdmin.auth.admin.getUserById(userId);
  const email = userData?.user?.email;
  const customer = await getStripe().customers.create({
    ...(email ? { email } : {}),
    metadata: { family_id: familyId },
  });
  const { error } = await supabaseAdmin
    .from("family_subscriptions")
    .upsert(
      { family_id: familyId, stripe_customer_id: customer.id, status: "none" },
      { onConflict: "family_id" },
    );
  if (error) throw new Error(`family_subscriptions upsert: ${error.code}`);
  return customer.id;
}

export type ReferralProcessResult = {
  markedPaid: number;
  credited: number;
  waitingCustomer: number;
  failed: number;
};

/**
 * Kvalifikacija preporuka; zove je isti cron kao i FIRA red (svakih 5 min),
 * neovisno o FIRA_ENABLED. Koraci:
 *   registered -> paid: obitelj preporucenog (vlasnik!) ima first_paid_at
 *   paid -> credited: proslo >= 30 dana od prve naplate, pretplata jos
 *     placa (active/past_due) -> kredit na balance preporucitelja
 * Redoslijed kod kreditiranja: prvo claim reda (credited), pa Stripe poziv,
 * uz povrat na 'paid' ako Stripe padne; pad izmedju je izgubljeni kredit
 * (vidljiv u logu), NIKAD dupli.
 */
export async function processReferrals(limit = 20): Promise<ReferralProcessResult> {
  const result: ReferralProcessResult = {
    markedPaid: 0,
    credited: 0,
    waitingCustomer: 0,
    failed: 0,
  };
  if (!stripeConfigured()) return result;

  /* 1) registered -> paid */
  const { data: registered } = await supabaseAdmin
    .from("referrals")
    .select("id, referred_user_id")
    .eq("status", "registered")
    .limit(limit);
  for (const row of registered ?? []) {
    const familyId = await ownedFamilyId(row.referred_user_id);
    if (!familyId) continue;
    const { data: sub } = await supabaseAdmin
      .from("family_subscriptions")
      .select("first_paid_at")
      .eq("family_id", familyId)
      .maybeSingle();
    if (!sub?.first_paid_at) continue;
    const { error } = await supabaseAdmin
      .from("referrals")
      .update({ status: "paid", first_paid_at: sub.first_paid_at, updated_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "registered");
    if (!error) result.markedPaid += 1;
  }

  /* 2) paid -> credited (nakon 30 placenih dana) */
  const edge = new Date(Date.now() - QUALIFY_AFTER_DAYS * 86_400_000).toISOString();
  const { data: due } = await supabaseAdmin
    .from("referrals")
    .select("id, referrer_user_id, referred_user_id, first_paid_at")
    .eq("status", "paid")
    .lte("first_paid_at", edge)
    .limit(limit);

  for (const row of due ?? []) {
    try {
      /* pretplata preporucenog mora jos placati */
      const familyId = await ownedFamilyId(row.referred_user_id);
      if (!familyId) continue;
      const { data: sub } = await supabaseAdmin
        .from("family_subscriptions")
        .select("status")
        .eq("family_id", familyId)
        .maybeSingle();
      if (!sub || !["active", "past_due"].includes(sub.status)) continue;

      const customerId = await ensureReferrerCustomer(row.referrer_user_id);
      if (!customerId) {
        /* preporucitelj jos nema vlastitu obitelj: pokusat cemo opet */
        result.waitingCustomer += 1;
        continue;
      }

      const reward = await rewardCents();
      if (reward === 0) continue;

      const { data: claimed } = await supabaseAdmin
        .from("referrals")
        .update({
          status: "credited",
          credited_at: new Date().toISOString(),
          reward_cents: reward,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id)
        .eq("status", "paid")
        .select("id")
        .maybeSingle();
      if (!claimed) continue;

      try {
        await getStripe().customers.createBalanceTransaction(customerId, {
          amount: -reward,
          currency: "eur",
          description: "Tejla program preporuka",
        });
        result.credited += 1;
      } catch (stripeErr) {
        await supabaseAdmin
          .from("referrals")
          .update({ status: "paid", credited_at: null, reward_cents: null })
          .eq("id", row.id);
        throw stripeErr;
      }
    } catch (err) {
      result.failed += 1;
      console.error("[preporuke] CREDIT_FAILED", row.id, (err as Error).message);
    }
  }

  return result;
}

export type ReferralOverview = {
  code: string;
  link: string;
  registered: number;
  credited: number;
  rewardEur: number;
  creditEur: number | null;
  nextChargeEur: number | null;
};

/** Pregled za karticu u aplikaciji: kod, brojke i kredit (zivo sa Stripea). */
export async function referralOverview(userId: string): Promise<ReferralOverview> {
  const code = await ensureReferralCode(userId);
  const base = (process.env["APP_BASE_URL"] ?? "https://app.tejla.app").replace(/\/+$/, "");

  const { count: registered } = await supabaseAdmin
    .from("referrals")
    .select("id", { count: "exact", head: true })
    .eq("referrer_user_id", userId);
  const { count: credited } = await supabaseAdmin
    .from("referrals")
    .select("id", { count: "exact", head: true })
    .eq("referrer_user_id", userId)
    .eq("status", "credited");

  let creditEur: number | null = null;
  let nextChargeEur: number | null = null;
  if (stripeConfigured()) {
    try {
      const familyId = await ownedFamilyId(userId);
      if (familyId) {
        const { data: sub } = await supabaseAdmin
          .from("family_subscriptions")
          .select("stripe_customer_id, status")
          .eq("family_id", familyId)
          .maybeSingle();
        if (sub?.stripe_customer_id) {
          const customer = await getStripe().customers.retrieve(sub.stripe_customer_id);
          if (!("deleted" in customer && customer.deleted)) {
            const balance = (customer as { balance?: number }).balance ?? 0;
            creditEur = balance < 0 ? Number((-balance / 100).toFixed(2)) : 0;
          }
          if (["active", "past_due"].includes(sub.status)) {
            try {
              const preview = await getStripe().invoices.createPreview({
                customer: sub.stripe_customer_id,
              });
              nextChargeEur = Number((Math.max(0, preview.amount_due) / 100).toFixed(2));
            } catch {
              /* preview je ukras; bez njega kartica i dalje radi */
            }
          }
        } else {
          creditEur = 0;
        }
      }
    } catch (err) {
      console.error("[preporuke] OVERVIEW_STRIPE_FAILED", (err as Error).message);
    }
  }

  const reward = await rewardCents();
  return {
    code,
    link: `${base}/preporuka/${code}`,
    registered: registered ?? 0,
    credited: credited ?? 0,
    rewardEur: Number((reward / 100).toFixed(2)),
    creditEur,
    nextChargeEur,
  };
}
