import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cs = vi.hoisted(() => ({
  owner: null as string | null,
  configured: true,
  subRow: null as Record<string, unknown> | null,
  membership: null as { family_id: string } | null,
  email: "vlasnik@example.com" as string | null,
  updates: [] as { id: string; params: Record<string, unknown> }[],
  upserts: [] as Record<string, unknown>[],
}));

vi.mock("./checkout.server", () => ({
  assertOwner: async () => cs.owner,
}));

vi.mock("./stripe.server", () => ({
  stripeConfigured: () => cs.configured,
  getStripe: () => ({
    subscriptions: {
      update: async (id: string, params: Record<string, unknown>) => {
        cs.updates.push({ id, params });
        return {
          id,
          object: "subscription",
          status: "active",
          customer: "cus_1",
          cancel_at_period_end: true,
          items: { data: [{ current_period_end: 1800000000, price: { id: "price_1" } }] },
        };
      },
    },
  }),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "family_subscriptions") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: cs.subRow }) }),
          }),
          upsert: async (row: Record<string, unknown>) => {
            cs.upserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === "family_users") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: cs.membership }) }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: cs.email ? { email: cs.email } : null },
          error: null,
        }),
      },
    },
  },
}));

vi.mock("@/lib/observability.server", () => ({
  reportServerError: async () => undefined,
}));

const { handleCancelRequest, cancelOwnerSubscriptionOnDeletion } = await import("./cancel.server");

const FAMILY = "11111111-1111-4111-8111-111111111111";

function request(body: unknown): Request {
  return new Request("http://localhost/api/billing/cancel", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  cs.owner = null;
  cs.configured = true;
  cs.subRow = null;
  cs.membership = null;
  cs.email = "vlasnik@example.com";
  cs.updates = [];
  cs.upserts = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("handleCancelRequest", () => {
  it("rejects a malformed body", async () => {
    const res = await handleCancelRequest(request({ familyId: "nije-uuid" }));
    expect(res.status).toBe(400);
  });

  it("allows only the family owner", async () => {
    cs.owner = null;
    const res = await handleCancelRequest(request({ familyId: FAMILY }));
    expect(res.status).toBe(403);
  });

  it("refuses when there is no live subscription", async () => {
    cs.owner = "user-1";
    cs.subRow = { stripe_subscription_id: "sub_1", status: "canceled" };
    const res = await handleCancelRequest(request({ familyId: FAMILY }));
    expect(res.status).toBe(400);
  });

  it("cancels at period end, syncs the row and emails the receipt", async () => {
    cs.owner = "user-1";
    cs.subRow = { stripe_subscription_id: "sub_1", status: "active", cancel_at_period_end: false };
    const res = await handleCancelRequest(request({ familyId: FAMILY }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; accessUntil: string; emailed: boolean };
    expect(body.ok).toBe(true);
    expect(body.emailed).toBe(true);
    expect(body.accessUntil).toBe(new Date(1800000000 * 1000).toISOString());

    expect(cs.updates).toEqual([{ id: "sub_1", params: { cancel_at_period_end: true } }]);
    expect(cs.upserts[0]).toMatchObject({ family_id: FAMILY, cancel_at_period_end: true });

    const sent = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const mail = JSON.parse((sent[1] as RequestInit).body as string);
    expect(mail.to).toEqual(["vlasnik@example.com"]);
    expect(mail.subject).toContain("Zaprimili smo tvoj zahtjev za raskid");
    expect(mail.text).toContain("zaprimljen je");
    expect(mail.reply_to).toBe("tejla@tejla.app");
  });

  it("still confirms the cancellation when the receipt mail fails", async () => {
    cs.owner = "user-1";
    cs.subRow = { stripe_subscription_id: "sub_1", status: "active" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("err", { status: 500 })),
    );
    const res = await handleCancelRequest(request({ familyId: FAMILY }));
    const body = (await res.json()) as { ok: boolean; emailed: boolean };
    expect(body.ok).toBe(true);
    expect(body.emailed).toBe(false);
  });
});

describe("cancelOwnerSubscriptionOnDeletion", () => {
  it("does nothing for a non-owner", async () => {
    cs.membership = null;
    expect(await cancelOwnerSubscriptionOnDeletion("user-1")).toBe(false);
    expect(cs.updates).toEqual([]);
  });

  it("cancels the owner's live subscription and sends the receipt", async () => {
    cs.membership = { family_id: FAMILY };
    cs.subRow = { stripe_subscription_id: "sub_9", status: "active", cancel_at_period_end: false };
    expect(await cancelOwnerSubscriptionOnDeletion("user-1")).toBe(true);
    expect(cs.updates).toEqual([{ id: "sub_9", params: { cancel_at_period_end: true } }]);
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("skips a subscription that is already cancelling", async () => {
    cs.membership = { family_id: FAMILY };
    cs.subRow = { stripe_subscription_id: "sub_9", status: "active", cancel_at_period_end: true };
    expect(await cancelOwnerSubscriptionOnDeletion("user-1")).toBe(false);
    expect(cs.updates).toEqual([]);
  });
});
