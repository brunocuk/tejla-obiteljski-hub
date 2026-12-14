import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Mailovi zivotnog ciklusa pretplate (Matejini konacni predlosci,
 * 14.12.2026.). Za sada samo br. 7: dobrodoslica vlasniku na pocetku
 * probe. Salje se obiteljima nastalim NAKON ukljucenja naplate
 * (enforced_at): postojece beta obitelji na dan lansiranja dobivaju
 * jednokratni mail br. 1 s landinga, pa ih ovaj krug preskace.
 *
 * Tocno jednom: red u lifecycle_emails se upise PRIJE slanja (unique
 * family_id+kind je claim, kao claimJob u invoice-jobs); padne li slanje,
 * red se brise pa sljedeci 5-min krug pokusa ponovno.
 */

const KIND_TRIAL_WELCOME = "trial-welcome";
/** Obitelji starije od ovoga ne dobivaju naknadnu dobrodoslicu (npr. prvi deploy). */
const LOOKBACK_DAYS = 3;
/** Resend dopusta 2 zahtjeva u sekundi; pauza izmedju slanja kao na landingu. */
const SEND_PAUSE_MS = 600;

export type LifecycleEmailsResult = { trialWelcomesSent: number };

type BillingSettings = {
  enforced: boolean;
  enforced_at: string | null;
  trial_days: number;
  referral_reward_cents: number;
};

function formatEur(cents: number): string {
  if (cents % 100 === 0) return `${cents / 100} €`;
  return `${(cents / 100).toFixed(2).replace(".", ",")} €`;
}

/* Kopija: Matejin predlozak br. 7; broj dana i iznos kredita prate
   billing_settings da mail ne laze kad se postavke promijene. */
function trialWelcomeEmail(trialDays: number, rewardCents: number): { subject: string; text: string } {
  return {
    subject: `Tvoja ${trialDays}-dnevna proba u Tejli je počela`,
    text: [
      "Bok!",
      "",
      `Hvala ti što daješ priliku Tejli. Imaš ${trialDays} dana besplatno, bez kartice. Kad proba završi, ti odlučuješ želiš li nastaviti uz pretplatu.`,
      "",
      "Za prvi unos isprobaj nešto što već imaš pri ruci. Recimo, učitaj screenshot poruke o pomaknutom treningu. Tejla će izdvojiti novi termin, a ti ga možeš provjeriti i spremiti.",
      "",
      "Otvori Tejlu: https://app.tejla.app",
      "",
      `Ako se nakon probe odlučiš za pretplatu, možeš je plaćati manje uz preporuke. Kad se netko prijavi preko tvoje poveznice i skupi 30 plaćenih dana, dobivaš ${formatEur(rewardCents)} kredita za iduću naplatu.`,
      "",
      "Ako zapneš ili ti u Tejli nešto nedostaje, javi nam se na tejla@tejla.app. Rado ćemo pomoći, a zanima nas i što ti se sviđa i što bi moglo bolje.",
      "",
      "Lijep pozdrav,",
      "Tejla",
      "",
      "Tejla pamti. Ti živiš.",
    ].join("\n"),
  };
}

async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env["RESEND_API_KEY"]}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [to],
        subject,
        text,
      }),
    });
    if (!res.ok) {
      console.error("[lifecycle] SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[lifecycle] SEND_FAILED", (err as Error).message);
    return false;
  }
}

export async function processLifecycleEmails(): Promise<LifecycleEmailsResult> {
  const result: LifecycleEmailsResult = { trialWelcomesSent: 0 };
  if (!process.env["RESEND_API_KEY"]) return result;

  const { data: settings } = await supabaseAdmin
    .from("billing_settings")
    .select("enforced, enforced_at, trial_days, referral_reward_cents")
    .limit(1)
    .maybeSingle();
  const billing = settings as BillingSettings | null;
  /* Prije lansiranja (enforced=false) sve je beta i mailovi su mrak;
     trial_days=0 znaci da probe nema pa nema ni dobrodoslice. */
  if (!billing?.enforced || !billing.enforced_at || billing.trial_days <= 0) return result;

  const lookback = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const cutoff = billing.enforced_at > lookback ? billing.enforced_at : lookback;

  const { data: familyRows, error: familiesError } = await supabaseAdmin
    .from("families")
    .select("id")
    .gt("created_at", cutoff)
    .limit(100);
  if (familiesError) {
    console.error("[lifecycle] FAMILIES_READ_FAILED", familiesError.code);
    return result;
  }
  const familyIds = (familyRows ?? []).map((f) => f.id as string);
  if (familyIds.length === 0) return result;

  const [{ data: sentRows }, { data: subRows }] = await Promise.all([
    supabaseAdmin
      .from("lifecycle_emails")
      .select("family_id")
      .eq("kind", KIND_TRIAL_WELCOME)
      .in("family_id", familyIds),
    /* Vec kupljena pretplata: proba im nije aktivna, dobrodoslicu probe preskacu
       (mail br. 11 nakon kupnje salje webhook). */
    supabaseAdmin.from("family_subscriptions").select("family_id").in("family_id", familyIds),
  ]);
  const skip = new Set([
    ...(sentRows ?? []).map((r) => r.family_id as string),
    ...(subRows ?? []).map((r) => r.family_id as string),
  ]);

  for (const familyId of familyIds) {
    if (skip.has(familyId)) continue;

    const { data: owner } = await supabaseAdmin
      .from("family_users")
      .select("user_id")
      .eq("family_id", familyId)
      .eq("role", "owner")
      .maybeSingle();
    if (!owner?.user_id) continue;
    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(owner.user_id as string);
    const email = userData?.user?.email;
    if (!email) continue;

    /* Claim prije slanja: 23505 znaci da je paralelni krug vec preuzeo. */
    const { error: claimError } = await supabaseAdmin
      .from("lifecycle_emails")
      .insert({ family_id: familyId, kind: KIND_TRIAL_WELCOME });
    if (claimError) continue;

    const { subject, text } = trialWelcomeEmail(
      billing.trial_days,
      billing.referral_reward_cents,
    );
    const sent = await sendMail(email, subject, text);
    if (!sent) {
      await supabaseAdmin
        .from("lifecycle_emails")
        .delete()
        .eq("family_id", familyId)
        .eq("kind", KIND_TRIAL_WELCOME);
      continue;
    }
    result.trialWelcomesSent += 1;
    await new Promise((resolve) => setTimeout(resolve, SEND_PAUSE_MS));
  }

  return result;
}
