import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { LEGAL_VERSION } from "@/lib/legal";
import {
  familyIdFromSubscription,
  mapSubscriptionToRow,
  type StripeSubscriptionLike,
} from "./subscription-map";
import { getStripe } from "./stripe.server";

/**
 * Stripe webhook: verifikacija potpisa + idempotencija kroz stripe_events
 * (svaki event se obradi tocno jednom; replay vraca 200 bez obrade).
 * Stanje pretplate se uvijek izvodi iz Stripe objekta (upsert), pa je i sama
 * obrada sigurna na ponavljanje.
 */
export async function handleStripeWebhookRequest(request: Request): Promise<Response> {
  const secret = process.env["STRIPE_WEBHOOK_SECRET"];
  if (!secret || !process.env["STRIPE_SECRET_KEY"]) {
    console.error("STRIPE_WEBHOOK_NOT_CONFIGURED");
    return Response.json({ error: "Webhook nije konfiguriran" }, { status: 500 });
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) return Response.json({ error: "Nedostaje potpis" }, { status: 400 });

  const payload = await request.text();
  const stripe = getStripe();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(payload, signature, secret);
  } catch {
    return Response.json({ error: "Potpis nije valjan" }, { status: 400 });
  }

  const stored = await supabaseAdmin
    .from("stripe_events")
    .insert({ id: event.id, type: event.type });
  if (stored.error) {
    if (stored.error.code === "23505") {
      return Response.json({ received: true, duplicate: true });
    }
    console.error("STRIPE_EVENT_STORE_ERROR", stored.error.code);
    return Response.json({ error: "Spremanje eventa nije uspjelo" }, { status: 500 });
  }

  try {
    await handleEvent(stripe, event);
  } catch (err) {
    // Obrada pala nakon upisa: makni zapis da Stripeov retry prodje ponovno.
    await supabaseAdmin.from("stripe_events").delete().eq("id", event.id);
    const { reportServerError } = await import("@/lib/observability.server");
    await reportServerError("stripe-webhook", `${event.type}: ${(err as Error).message}`, 500);
    return Response.json({ error: "Obrada nije uspjela" }, { status: 500 });
  }

  return Response.json({ received: true });
}

async function handleEvent(stripe: Stripe, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const familyId = session.client_reference_id ?? session.metadata?.["family_id"] ?? null;
      const subscriptionId =
        typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      if (!subscriptionId) return;
      const sub = await stripe.subscriptions.retrieve(subscriptionId);
      const tosAccepted = session.consent?.terms_of_service === "accepted";
      await upsertSubscription(sub as unknown as StripeSubscriptionLike, familyId, {
        ...(tosAccepted
          ? { tos_accepted_at: new Date().toISOString(), tos_version: LEGAL_VERSION }
          : {}),
      });
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as unknown as StripeSubscriptionLike;
      await upsertSubscription(sub, familyIdFromSubscription(sub));
      return;
    }
    /* invoice.paid pokriva i racune bez naplate (kredit pokrio sve, 0,00):
       za njih payment_succeeded ne mora stici. Dupli upis sprjecavaju
       idempotencije (first_paid_at is null, unique indeks na invoice_jobs). */
    case "invoice.paid":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const subscriptionId = subscriptionIdFromInvoice(invoice);
      if (subscriptionId) {
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        await upsertSubscription(
          sub as unknown as StripeSubscriptionLike,
          familyIdFromSubscription(sub as unknown as StripeSubscriptionLike),
        );
      }
      if (event.type !== "invoice.payment_failed") {
        await markFirstPaid(invoice);
        await enqueueInvoiceJob(invoice);
      }
      return;
    }
    case "charge.refunded": {
      await enqueueStornoJobs(event.data.object);
      return;
    }
    case "refund.created": {
      await enqueueStornoFromRefund(stripe, event.data.object as Stripe.Refund);
      return;
    }
    /* Osporene uplate (ZAVRSNA PROVJERA 7.12.): otvaranje disputea odmah
       javlja administratorima (rjesava se rucno u Stripe dashboardu, rok za
       odgovor je kratak); izgubljeni dispute uz to odmah raskida pretplatu,
       novac je vracen kupcu pa pristup prestaje. */
    case "charge.dispute.created": {
      await notifyDispute(event.data.object, "otvoren");
      return;
    }
    case "charge.dispute.closed": {
      const dispute = event.data.object;
      await notifyDispute(dispute, `zatvoren (${dispute.status})`);
      if (dispute.status === "lost") {
        await cancelSubscriptionForDispute(stripe, dispute);
      }
      return;
    }
    default:
      return;
  }
}

async function notifyDispute(dispute: Stripe.Dispute, state: string): Promise<void> {
  const { sendAdminAlert } = await import("@/lib/observability.server");
  const amount = (dispute.amount / 100).toFixed(2);
  await sendAdminAlert(`Tejla Stripe: dispute ${state}`, [
    `Dispute ${dispute.id} je ${state}.`,
    `Iznos: ${amount} ${dispute.currency?.toUpperCase() ?? ""}, razlog: ${dispute.reason ?? "nepoznat"}.`,
    "Pogledati Stripe dashboard (Payments -> Disputes); rok za odgovor je kratak.",
  ]);
}

/** Izgubljeni dispute: pretplata se odmah otkazuje (bez cekanja kraja
    razdoblja); customer.subscription.deleted event zatim sinkronizira red. */
async function cancelSubscriptionForDispute(stripe: Stripe, dispute: Stripe.Dispute): Promise<void> {
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return;
  const charge = await stripe.charges.retrieve(chargeId);
  const customerId = typeof charge.customer === "string" ? charge.customer : charge.customer?.id;
  if (!customerId) return;
  const { data: sub } = await supabaseAdmin
    .from("family_subscriptions")
    .select("stripe_subscription_id, status")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (!sub?.stripe_subscription_id) return;
  if (!["active", "trialing", "past_due", "unpaid"].includes(sub.status)) return;
  await stripe.subscriptions.cancel(sub.stripe_subscription_id);
}

/** Invoice → subscription id; basil API ga drzi u parent.subscription_details. */
function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const legacy = (invoice as unknown as { subscription?: string | { id: string } | null })
    .subscription;
  if (typeof legacy === "string") return legacy;
  if (legacy && typeof legacy === "object") return legacy.id;
  const parent = (
    invoice as unknown as {
      parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
    }
  ).parent;
  const viaParent = parent?.subscription_details?.subscription;
  if (typeof viaParent === "string") return viaParent;
  if (viaParent && typeof viaParent === "object") return viaParent.id;
  return null;
}

async function upsertSubscription(
  sub: StripeSubscriptionLike,
  familyId: string | null,
  extra: Record<string, string> = {},
): Promise<void> {
  const row = mapSubscriptionToRow(sub);
  let targetFamily = familyId;
  if (!targetFamily) {
    const { data } = await supabaseAdmin
      .from("family_subscriptions")
      .select("family_id")
      .eq("stripe_customer_id", row.stripe_customer_id)
      .maybeSingle();
    targetFamily = data?.family_id ?? null;
  }
  if (!targetFamily) {
    // Bez obitelji nema reda: event je vjerojatno iz rucnog testa u dashboardu.
    console.error("STRIPE_SYNC_NO_FAMILY", row.stripe_subscription_id);
    return;
  }
  const { error } = await supabaseAdmin.from("family_subscriptions").upsert(
    { family_id: targetFamily, ...row, ...extra, updated_at: new Date().toISOString() },
    { onConflict: "family_id" },
  );
  if (error) throw new Error(`family_subscriptions upsert: ${error.code}`);
}

/**
 * Prva uspjesna naplata obitelji: sidro za program preporuka (30 dana).
 * Racun u cijelosti pokriven kreditom (amount_paid 0, total > 0) je i dalje
 * kupnja, pa se racuna kao placen.
 */
async function markFirstPaid(invoice: Stripe.Invoice): Promise<void> {
  if ((invoice.total ?? invoice.amount_paid ?? 0) <= 0) return;
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  if (!customerId) return;
  const { error } = await supabaseAdmin
    .from("family_subscriptions")
    .update({ first_paid_at: new Date().toISOString() })
    .eq("stripe_customer_id", customerId)
    .is("first_paid_at", null);
  if (error) console.error("STRIPE_FIRST_PAID_MARK_FAILED", error.code);
}

/** Razdoblje pretplate s prve stavke racuna (unix sekunde -> ISO). */
function invoicePeriod(invoice: Stripe.Invoice): { start: string | null; end: string | null } {
  const line = invoice.lines?.data?.[0] as unknown as
    | { period?: { start?: number | null; end?: number | null } | null }
    | undefined;
  const toIso = (unix: number | null | undefined) =>
    typeof unix === "number" && unix > 0 ? new Date(unix * 1000).toISOString() : null;
  return { start: toIso(line?.period?.start), end: toIso(line?.period?.end) };
}

/** Interval plana: iz price objekta ako postoji, inace iz duljine razdoblja. */
function invoicePlanInterval(
  invoice: Stripe.Invoice,
  period: { start: string | null; end: string | null },
): "month" | "year" | null {
  const line = invoice.lines?.data?.[0] as unknown as
    | {
        price?: { recurring?: { interval?: string | null } | null } | null;
        plan?: { interval?: string | null } | null;
      }
    | undefined;
  const direct = line?.price?.recurring?.interval ?? line?.plan?.interval;
  if (direct === "month" || direct === "year") return direct;
  if (period.start && period.end) {
    const days = (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000;
    return days > 200 ? "year" : "month";
  }
  return null;
}

/**
 * FIRA red (Faza 3): puni se samo uz FIRA_ENABLED; dupli insert je no-op.
 * Uz naplatu se odmah spremaju i podaci za izdavanje (kupac, razdoblje,
 * interval, drzava za OSS prag), pa obrada reda ne ovisi o Stripe API-ju.
 */
async function enqueueInvoiceJob(invoice: Stripe.Invoice): Promise<void> {
  if (process.env["FIRA_ENABLED"] !== "true") return;
  /* Puna cijena je invoice.total; razlika do naplacenog je iskoristeni Tejla
     kredit (customer balance). Racun se izdaje i kad kredit pokrije sve
     (amount_paid 0), po uputi racunovotkinje (7.12.2026.). */
  const paidAmount = invoice.amount_paid ?? 0;
  const fullAmount = invoice.total ?? paidAmount;
  if (!invoice.id || fullAmount <= 0) return;
  const credit = Math.max(0, fullAmount - paidAmount);
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  const { data: subRow } = customerId
    ? await supabaseAdmin
        .from("family_subscriptions")
        .select("family_id")
        .eq("stripe_customer_id", customerId)
        .maybeSingle()
    : { data: null };
  const period = invoicePeriod(invoice);
  const { error } = await supabaseAdmin.from("invoice_jobs").insert({
    kind: "invoice",
    stripe_invoice_id: invoice.id,
    amount_total: paidAmount,
    amount_full: fullAmount,
    amount_credit: credit,
    currency: invoice.currency ?? "eur",
    customer_email: invoice.customer_email,
    customer_name: invoice.customer_name ?? null,
    customer_country: invoice.customer_address?.country ?? null,
    period_start: period.start,
    period_end: period.end,
    plan_interval: invoicePlanInterval(invoice, period),
    family_id: subRow?.family_id ?? null,
  });
  if (error && error.code !== "23505") throw new Error(`invoice_jobs insert: ${error.code}`);
}

/**
 * Primarni put za povrate (basil API): charge vise NE nosi refunds listu ni
 * invoice referencu (E2E nalaz 30.11.), pa se racun pronalazi kroz
 * invoice_payments vezu payment_intenta. charge.refunded handler ispod
 * ostaje kao legacy fallback za starije oblike; dupli upis sprjecava
 * partial unique indeks na stripe_refund_id.
 */
async function enqueueStornoFromRefund(stripe: Stripe, refund: Stripe.Refund): Promise<void> {
  if (process.env["FIRA_ENABLED"] !== "true") return;
  if (!refund.id || !refund.amount) return;
  if (refund.status && refund.status !== "succeeded") return;

  let invoiceId: string | null = null;
  const chargeId = typeof refund.charge === "string" ? refund.charge : refund.charge?.id;
  if (chargeId) {
    try {
      const charge = await stripe.charges.retrieve(chargeId);
      invoiceId = legacyChargeInvoiceId(charge);
    } catch (err) {
      console.error("STRIPE_REFUND_CHARGE_FETCH", refund.id, (err as Error).message);
    }
  }
  const paymentIntentId =
    typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  if (!invoiceId && paymentIntentId) {
    const payments = await stripe.invoicePayments.list({
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      limit: 1,
    });
    const invoice = payments.data[0]?.invoice;
    invoiceId = typeof invoice === "string" ? invoice : (invoice?.id ?? null);
  }
  if (!invoiceId) {
    // Povrat bez racuna (npr. jednokratna naplata izvan pretplata): nema storna.
    console.error("STRIPE_REFUND_NO_INVOICE", refund.id);
    return;
  }

  const { error } = await supabaseAdmin.from("invoice_jobs").insert({
    kind: "storno",
    stripe_invoice_id: invoiceId,
    stripe_refund_id: refund.id,
    amount_total: refund.amount,
    currency: refund.currency ?? "eur",
  });
  if (error && error.code !== "23505") throw new Error(`invoice_jobs storno: ${error.code}`);
}

function legacyChargeInvoiceId(charge: Stripe.Charge): string | null {
  const invoice = (charge as unknown as { invoice?: string | { id: string } | null }).invoice;
  if (typeof invoice === "string") return invoice;
  return invoice?.id ?? null;
}

async function enqueueStornoJobs(charge: Stripe.Charge): Promise<void> {
  if (process.env["FIRA_ENABLED"] !== "true") return;
  const invoiceId =
    typeof (charge as unknown as { invoice?: string | { id: string } | null }).invoice === "string"
      ? ((charge as unknown as { invoice: string }).invoice)
      : ((charge as unknown as { invoice?: { id: string } | null }).invoice?.id ?? null);
  if (!invoiceId) return;
  const refunds = charge.refunds?.data ?? [];
  for (const refund of refunds) {
    const { error } = await supabaseAdmin.from("invoice_jobs").insert({
      kind: "storno",
      stripe_invoice_id: invoiceId,
      stripe_refund_id: refund.id,
      amount_total: refund.amount,
      currency: refund.currency ?? "eur",
    });
    if (error && error.code !== "23505") throw new Error(`invoice_jobs storno: ${error.code}`);
  }
}
