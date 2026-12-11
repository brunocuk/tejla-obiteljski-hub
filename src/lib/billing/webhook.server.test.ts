import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

type UpsertRow = Record<string, unknown>;

const state = {
  eventInsertError: null as null | { code: string },
  upsertError: null as null | { code: string },
  upserts: [] as UpsertRow[],
  eventDeletes: [] as string[],
  invoiceJobs: [] as UpsertRow[],
  lookupFamilyByCustomer: null as string | null,
  chargeInvoiceId: null as string | null,
  chargeCustomerId: null as string | null,
  invoicePayments: [] as { invoice: string }[],
  firstPaidMarks: [] as UpsertRow[],
  disputeSubId: null as string | null,
  disputeSubStatus: "active",
  subCancels: [] as string[],
  adminAlerts: [] as { subject: string; lines: string[] }[],
};

/* getStripe se mocka: potpis ide kroz pravi webhooks modul, a mrezni pozivi
   (charges/invoicePayments za refund.created put) kroz stanje testa. */
vi.mock("./stripe.server", () => ({
  getStripe: () => ({
    webhooks: stripeForSigning.webhooks,
    charges: {
      retrieve: async () => ({
        invoice: state.chargeInvoiceId,
        customer: state.chargeCustomerId,
      }),
    },
    invoicePayments: { list: async () => ({ data: state.invoicePayments }) },
    subscriptions: {
      retrieve: async (id: string) => {
        throw new Error(`subscriptions.retrieve nije mockan (${id})`);
      },
      cancel: async (id: string) => {
        state.subCancels.push(id);
        return { id, status: "canceled" };
      },
    },
  }),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "stripe_events") {
        return {
          insert: async () => ({ error: state.eventInsertError }),
          delete: () => ({
            eq: async (_col: string, id: string) => {
              state.eventDeletes.push(id);
              return { error: null };
            },
          }),
        };
      }
      if (table === "family_subscriptions") {
        return {
          upsert: async (row: UpsertRow) => {
            state.upserts.push(row);
            return { error: state.upsertError };
          },
          update: (fields: UpsertRow) => ({
            eq: () => ({
              is: async () => {
                state.firstPaidMarks.push(fields);
                return { error: null };
              },
            }),
          }),
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data:
                  state.lookupFamilyByCustomer || state.disputeSubId
                    ? {
                        family_id: state.lookupFamilyByCustomer,
                        stripe_subscription_id: state.disputeSubId,
                        status: state.disputeSubStatus,
                      }
                    : null,
              }),
            }),
          }),
        };
      }
      if (table === "invoice_jobs") {
        return {
          insert: async (row: UpsertRow) => {
            state.invoiceJobs.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

vi.mock("@/lib/observability.server", () => ({
  sendAdminAlert: async (subject: string, lines: string[]) => {
    state.adminAlerts.push({ subject, lines });
    return true;
  },
  reportServerError: async () => undefined,
}));

const SECRET = "whsec_test_tajna";
const stripeForSigning = new Stripe("sk_test_dummy");

function signedRequest(event: Record<string, unknown>): Request {
  const payload = JSON.stringify(event);
  const header = stripeForSigning.webhooks.generateTestHeaderString({
    payload,
    secret: SECRET,
  });
  return new Request("http://localhost/api/stripe-webhook", {
    method: "POST",
    headers: { "stripe-signature": header },
    body: payload,
  });
}

function subscriptionEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_test_1",
    object: "event",
    type: "customer.subscription.updated",
    data: {
      object: {
        id: "sub_1",
        object: "subscription",
        status: "active",
        customer: "cus_1",
        cancel_at_period_end: false,
        metadata: { family_id: "11111111-1111-4111-8111-111111111111" },
        items: { data: [{ current_period_end: 1800000000, price: { id: "price_1" } }] },
        ...overrides,
      },
    },
  };
}

const { handleStripeWebhookRequest } = await import("./webhook.server");

beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  state.eventInsertError = null;
  state.upsertError = null;
  state.upserts = [];
  state.eventDeletes = [];
  state.invoiceJobs = [];
  state.lookupFamilyByCustomer = null;
  state.chargeInvoiceId = null;
  state.chargeCustomerId = null;
  state.invoicePayments = [];
  state.firstPaidMarks = [];
  state.disputeSubId = null;
  state.disputeSubStatus = "active";
  state.subCancels = [];
  state.adminAlerts = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("handleStripeWebhookRequest", () => {
  it("fails closed (500) when webhook secret is not configured", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const res = await handleStripeWebhookRequest(signedRequest(subscriptionEvent()));
    expect(res.status).toBe(500);
    expect(state.upserts).toHaveLength(0);
  });

  it("rejects a missing signature with 400", async () => {
    const res = await handleStripeWebhookRequest(
      new Request("http://localhost/api/stripe-webhook", {
        method: "POST",
        body: JSON.stringify(subscriptionEvent()),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an invalid signature with 400", async () => {
    const payload = JSON.stringify(subscriptionEvent());
    const res = await handleStripeWebhookRequest(
      new Request("http://localhost/api/stripe-webhook", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=deadbeef" },
        body: payload,
      }),
    );
    expect(res.status).toBe(400);
    expect(state.upserts).toHaveLength(0);
  });

  it("syncs subscription state from a signed subscription.updated event", async () => {
    const res = await handleStripeWebhookRequest(signedRequest(subscriptionEvent()));
    expect(res.status).toBe(200);
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0]).toMatchObject({
      family_id: "11111111-1111-4111-8111-111111111111",
      stripe_subscription_id: "sub_1",
      stripe_customer_id: "cus_1",
      status: "active",
      price_id: "price_1",
    });
  });

  it("resolves the family through the customer id when metadata is missing", async () => {
    state.lookupFamilyByCustomer = "22222222-2222-4222-8222-222222222222";
    const res = await handleStripeWebhookRequest(
      signedRequest(subscriptionEvent({ metadata: {} })),
    );
    expect(res.status).toBe(200);
    expect(state.upserts[0]).toMatchObject({
      family_id: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("skips processing for a duplicate event id but still returns 200", async () => {
    state.eventInsertError = { code: "23505" };
    const res = await handleStripeWebhookRequest(signedRequest(subscriptionEvent()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(state.upserts).toHaveLength(0);
  });

  it("releases the event id when processing fails so Stripe can retry", async () => {
    state.upsertError = { code: "XX000" };
    const res = await handleStripeWebhookRequest(signedRequest(subscriptionEvent()));
    expect(res.status).toBe(500);
    expect(state.eventDeletes).toEqual(["evt_test_1"]);
  });

  it("ignores unhandled event types with 200", async () => {
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_other",
        object: "event",
        type: "customer.created",
        data: { object: { id: "cus_9", object: "customer" } },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.upserts).toHaveLength(0);
  });

  it("does not enqueue FIRA jobs while FIRA_ENABLED is off", async () => {
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_1",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_1",
            object: "invoice",
            amount_paid: 500,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs).toHaveLength(0);
  });

  it("enqueues an idempotent FIRA invoice job when FIRA_ENABLED is on", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    state.lookupFamilyByCustomer = "33333333-3333-4333-8333-333333333333";
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_2",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_2",
            object: "invoice",
            amount_paid: 500,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs).toHaveLength(1);
    expect(state.invoiceJobs[0]).toMatchObject({
      kind: "invoice",
      stripe_invoice_id: "in_2",
      amount_total: 500,
      customer_email: "kupac@example.com",
      family_id: "33333333-3333-4333-8333-333333333333",
    });
  });

  it("records full price and used credit when customer balance reduced the charge", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_credit",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_credit",
            object: "invoice",
            total: 799,
            amount_paid: 699,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs[0]).toMatchObject({
      stripe_invoice_id: "in_credit",
      amount_total: 699,
      amount_full: 799,
      amount_credit: 100,
    });
  });

  it("enqueues a 0,00 invoice job from invoice.paid when credit covered everything", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_zero",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_zero",
            object: "invoice",
            total: 799,
            amount_paid: 0,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs[0]).toMatchObject({
      stripe_invoice_id: "in_zero",
      amount_total: 0,
      amount_full: 799,
      amount_credit: 799,
    });
  });

  it("captures issuing details (customer, period, interval) on the FIRA job", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_3",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_3",
            object: "invoice",
            amount_paid: 799,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
            customer_name: "Marija Marić",
            customer_address: { country: "HR" },
            lines: {
              data: [
                {
                  period: { start: 1764489600, end: 1767168000 },
                  price: { recurring: { interval: "month" } },
                },
              ],
            },
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs).toHaveLength(1);
    expect(state.invoiceJobs[0]).toMatchObject({
      stripe_invoice_id: "in_3",
      customer_name: "Marija Marić",
      customer_country: "HR",
      period_start: new Date(1764489600 * 1000).toISOString(),
      period_end: new Date(1767168000 * 1000).toISOString(),
      plan_interval: "month",
    });
  });

  it("enqueues a storno job from refund.created via the invoice_payments link", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    /* basil: charge nema invoice referencu, racun se nalazi preko payment intenta */
    state.chargeInvoiceId = null;
    state.invoicePayments = [{ invoice: "in_ref_1" }];
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_refund_1",
        object: "event",
        type: "refund.created",
        data: {
          object: {
            id: "re_1",
            object: "refund",
            amount: 300,
            currency: "eur",
            status: "succeeded",
            charge: "ch_1",
            payment_intent: "pi_1",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs).toHaveLength(1);
    expect(state.invoiceJobs[0]).toMatchObject({
      kind: "storno",
      stripe_invoice_id: "in_ref_1",
      stripe_refund_id: "re_1",
      amount_total: 300,
    });
  });

  it("skips refunds that have no linked invoice", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_refund_2",
        object: "event",
        type: "refund.created",
        data: {
          object: {
            id: "re_2",
            object: "refund",
            amount: 300,
            currency: "eur",
            status: "succeeded",
            charge: "ch_2",
            payment_intent: "pi_2",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs).toHaveLength(0);
  });

  it("derives a yearly interval from the period length when price data is absent", async () => {
    vi.stubEnv("FIRA_ENABLED", "true");
    const yearSeconds = 365 * 86400;
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_inv_4",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_4",
            object: "invoice",
            amount_paid: 6999,
            currency: "eur",
            customer: "cus_1",
            customer_email: "kupac@example.com",
            lines: { data: [{ period: { start: 1764489600, end: 1764489600 + yearSeconds } }] },
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.invoiceJobs[0]).toMatchObject({
      stripe_invoice_id: "in_4",
      plan_interval: "year",
    });
  });

  it("alerts admins when a dispute is opened, without touching the subscription", async () => {
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_dispute_1",
        object: "event",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_1",
            object: "dispute",
            amount: 799,
            currency: "eur",
            reason: "fraudulent",
            status: "needs_response",
            charge: "ch_1",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.adminAlerts).toHaveLength(1);
    expect(state.adminAlerts[0]!.subject).toContain("dispute otvoren");
    expect(state.adminAlerts[0]!.lines.join("\n")).toContain("7.99");
    expect(state.subCancels).toEqual([]);
  });

  it("cancels the subscription immediately when a dispute is lost", async () => {
    state.chargeCustomerId = "cus_1";
    state.disputeSubId = "sub_1";
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_dispute_2",
        object: "event",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_2",
            object: "dispute",
            amount: 799,
            currency: "eur",
            reason: "fraudulent",
            status: "lost",
            charge: "ch_1",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.subCancels).toEqual(["sub_1"]);
    expect(state.adminAlerts[0]!.subject).toContain("zatvoren (lost)");
  });

  it("does not cancel anything when a dispute is won", async () => {
    state.chargeCustomerId = "cus_1";
    state.disputeSubId = "sub_1";
    const res = await handleStripeWebhookRequest(
      signedRequest({
        id: "evt_dispute_3",
        object: "event",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_3",
            object: "dispute",
            amount: 799,
            currency: "eur",
            reason: "fraudulent",
            status: "won",
            charge: "ch_1",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.subCancels).toEqual([]);
    expect(state.adminAlerts).toHaveLength(1);
  });

});
