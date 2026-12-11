import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertOwner } from "./checkout.server";
import { getStripe, stripeConfigured } from "./stripe.server";
import { mapSubscriptionToRow, type StripeSubscriptionLike } from "./subscription-map";

/**
 * Jednostrani mrezni raskid pretplate (Matejin zahtjev 7.12.2026., EU
 * pravilo o raskidu na daljinu): vlasnik raskida u aplikaciji jednim
 * potezom, a potvrda primitka raskida odmah ide e-mailom (trajni medij).
 * Raskid je cancel_at_period_end: placeno razdoblje vrijedi do kraja,
 * daljnjih naplata nema. Ponovno ukljucivanje ide novom kupnjom ili kroz
 * Stripe portal dok pretplata jos traje.
 */

const LIVE_STATUSES = ["active", "trialing", "past_due"];

export async function handleCancelRequest(request: Request): Promise<Response> {
  let familyId = "";
  try {
    const body = (await request.json()) as { familyId?: unknown };
    familyId = typeof body.familyId === "string" ? body.familyId : "";
  } catch {
    familyId = "";
  }
  if (!/^[0-9a-f-]{36}$/i.test(familyId)) {
    return Response.json({ error: "Neispravan zahtjev" }, { status: 400 });
  }

  const userId = await assertOwner(request, familyId);
  if (!userId) {
    return Response.json(
      { error: "Samo vlasnik obitelji može upravljati pretplatom." },
      { status: 403 },
    );
  }

  const { data: sub } = await supabaseAdmin
    .from("family_subscriptions")
    .select("stripe_subscription_id, status, cancel_at_period_end")
    .eq("family_id", familyId)
    .maybeSingle();
  if (!sub?.stripe_subscription_id || !LIVE_STATUSES.includes(sub.status)) {
    return Response.json({ error: "Nema aktivne pretplate za raskid." }, { status: 400 });
  }
  if (!stripeConfigured()) {
    return Response.json({ error: "Naplata još nije konfigurirana." }, { status: 500 });
  }

  const stripe = getStripe();
  const updated = await stripe.subscriptions.update(sub.stripe_subscription_id, {
    cancel_at_period_end: true,
  });

  /* Sync odmah (webhook customer.subscription.updated stize i potvrdjuje). */
  const row = mapSubscriptionToRow(updated as unknown as StripeSubscriptionLike);
  const { error: syncError } = await supabaseAdmin
    .from("family_subscriptions")
    .upsert(
      { family_id: familyId, ...row, updated_at: new Date().toISOString() },
      { onConflict: "family_id" },
    );
  if (syncError) console.error("CANCEL_SYNC_FAILED", syncError.code);

  const emailed = await sendCancellationReceipt(userId, row.current_period_end);
  return Response.json({ ok: true, accessUntil: row.current_period_end, emailed });
}

/**
 * Brisanje racuna platitelja mora raskinuti i Stripe pretplatu (bug nadjen
 * u ZAVRSNOJ PROVJERI 7.12.2026.): bez ovoga bi se izbrisanom korisniku
 * kartica i dalje teretila. Best-effort: pad raskida ne smije blokirati
 * pravo na brisanje racuna; gresku loga pozivatelj.
 */
export async function cancelOwnerSubscriptionOnDeletion(userId: string): Promise<boolean> {
  if (!stripeConfigured()) return false;
  const { data: membership } = await supabaseAdmin
    .from("family_users")
    .select("family_id")
    .eq("user_id", userId)
    .eq("role", "owner")
    .maybeSingle();
  if (!membership) return false;

  const { data: sub } = await supabaseAdmin
    .from("family_subscriptions")
    .select("stripe_subscription_id, status, cancel_at_period_end")
    .eq("family_id", membership.family_id)
    .maybeSingle();
  if (!sub?.stripe_subscription_id || !LIVE_STATUSES.includes(sub.status)) return false;
  if (sub.cancel_at_period_end) return false;

  const stripe = getStripe();
  const updated = await stripe.subscriptions.update(sub.stripe_subscription_id, {
    cancel_at_period_end: true,
  });
  const row = mapSubscriptionToRow(updated as unknown as StripeSubscriptionLike);
  await supabaseAdmin
    .from("family_subscriptions")
    .upsert(
      { family_id: membership.family_id, ...row, updated_at: new Date().toISOString() },
      { onConflict: "family_id" },
    );
  /* Potvrda ide prije brisanja auth racuna, dok adresa jos postoji. */
  await sendCancellationReceipt(userId, row.current_period_end);
  return true;
}

/** Potvrda primitka raskida na trajnom mediju (e-mail kroz Resend). */
async function sendCancellationReceipt(
  userId: string,
  accessUntilIso: string | null,
): Promise<boolean> {
  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey) return false;

  const { data: userData, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  const email = userData?.user?.email;
  if (error || !email) {
    console.error("CANCEL_RECEIPT_NO_EMAIL", error?.message ?? "missing");
    return false;
  }

  const hr = new Intl.DateTimeFormat("hr-HR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Zagreb",
  });
  const receivedLine = `Primili smo tvoj raskid pretplate ${hr.format(new Date())} i on je odmah proveden. Daljnjih naplata neće biti.`;
  const accessLine = accessUntilIso
    ? `Pretplata vrijedi do ${new Intl.DateTimeFormat("hr-HR", { dateStyle: "medium", timeZone: "Europe/Zagreb" }).format(new Date(accessUntilIso))}; do tada Tejla radi kao i dosad, a nakon toga još 30 dana možeš pregledavati postojeće obveze i preuzeti svoje podatke.`
    : "Do kraja plaćenog razdoblja Tejla radi kao i dosad, a nakon toga još 30 dana možeš pregledavati postojeće obveze i preuzeti svoje podatke.";

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [email],
        subject: "Potvrda raskida Tejla pretplate",
        text: [
          "Bok,",
          "",
          receivedLine,
          "",
          accessLine,
          "",
          "Ako se predomisliš, pretplatu u aplikaciji možeš ponovno uključiti u bilo kojem trenutku.",
          "",
          "Ako imaš pitanje, piši nam na tejla@tejla.app.",
          "",
          "Tejla pamti. Ti živiš.",
        ].join("\n"),
      }),
    });
    if (!res.ok) {
      const { reportServerError } = await import("@/lib/observability.server");
      await reportServerError("billing-cancel", "RECEIPT_SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    const { reportServerError } = await import("@/lib/observability.server");
    await reportServerError("billing-cancel", `RECEIPT_SEND_FAILED ${(err as Error).message}`);
    return false;
  }
}
