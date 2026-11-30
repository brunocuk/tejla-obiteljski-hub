import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { method: string; args: unknown[] };
type Entry = { table: string; calls: Call[] };

const state = {
  resolvers: {} as Record<string, (calls: Call[]) => { data: unknown; error: unknown; count?: number }>,
  log: [] as Entry[],
  balanceTxs: [] as { customer: string; amount: number }[],
  balanceTxError: null as Error | null,
  createdCustomers: 0,
};

const CHAIN = ["select", "update", "insert", "upsert", "eq", "lte", "is", "limit", "order"];

function chain(table: string) {
  const entry: Entry = { table, calls: [] };
  state.log.push(entry);
  const resolve = () => {
    const resolver = state.resolvers[table] ?? (() => ({ data: null, error: null }));
    return Promise.resolve(resolver(entry.calls));
  };
  const proxy: Record<string, unknown> = {};
  for (const m of CHAIN) {
    proxy[m] = (...args: unknown[]) => {
      entry.calls.push({ method: m, args });
      return proxy;
    };
  }
  proxy["maybeSingle"] = () => {
    entry.calls.push({ method: "maybeSingle", args: [] });
    return resolve();
  };
  proxy["then"] = (ok: (v: unknown) => unknown, err: (e: unknown) => unknown) =>
    resolve().then(ok, err);
  return proxy;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => chain(table),
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "ref@example.com" } } }) } },
  },
}));

vi.mock("./stripe.server", () => ({
  stripeConfigured: () => Boolean(process.env["STRIPE_SECRET_KEY"]),
  getStripe: () => ({
    customers: {
      create: async () => {
        state.createdCustomers += 1;
        return { id: "cus_new" };
      },
      createBalanceTransaction: async (customer: string, params: { amount: number }) => {
        if (state.balanceTxError) throw state.balanceTxError;
        state.balanceTxs.push({ customer, amount: params.amount });
        return { id: "cbtxn_1" };
      },
      retrieve: async () => ({ balance: -500 }),
    },
    invoices: { createPreview: async () => ({ amount_due: 299 }) },
  }),
}));

const { generateReferralCode, normalizeReferralCode, recordReferral, processReferrals } =
  await import("./referrals.server");

function has(calls: Call[], method: string, firstArg?: unknown): Call | undefined {
  return calls.find(
    (c) => c.method === method && (firstArg === undefined || c.args[0] === firstArg),
  );
}

beforeEach(() => {
  state.resolvers = {};
  state.log.length = 0;
  state.balanceTxs = [];
  state.balanceTxError = null;
  state.createdCustomers = 0;
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("referral codes", () => {
  it("generates readable codes from the safe alphabet", () => {
    const code = generateReferralCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(code).not.toMatch(/[O0I1L]/);
  });

  it("normalizes case and rejects junk", () => {
    expect(normalizeReferralCode(" abcd2345 ")).toBe("ABCD2345");
    expect(normalizeReferralCode("x")).toBe("");
    expect(normalizeReferralCode("../etc")).toBe("");
    expect(normalizeReferralCode(undefined)).toBe("");
  });
});

describe("recordReferral", () => {
  it("silently ignores unknown codes", async () => {
    state.resolvers["referral_codes"] = () => ({ data: null, error: null });
    await recordReferral("user-novi", "ABCD2345");
    expect(state.log.filter((e) => e.table === "referrals")).toHaveLength(0);
  });

  it("blocks self-referral", async () => {
    state.resolvers["referral_codes"] = () => ({ data: { user_id: "user-novi" }, error: null });
    await recordReferral("user-novi", "ABCD2345");
    expect(state.log.filter((e) => e.table === "referrals")).toHaveLength(0);
  });

  it("stores a valid referral", async () => {
    state.resolvers["referral_codes"] = () => ({ data: { user_id: "user-stari" }, error: null });
    let inserted: Record<string, unknown> | null = null;
    state.resolvers["referrals"] = (calls) => {
      const ins = has(calls, "insert");
      if (ins) inserted = ins.args[0] as Record<string, unknown>;
      return { data: null, error: null };
    };
    await recordReferral("user-novi", "abcd2345");
    expect(inserted).toMatchObject({
      referrer_user_id: "user-stari",
      referred_user_id: "user-novi",
      code: "ABCD2345",
    });
  });
});

describe("processReferrals", () => {
  const PAID_LONG_AGO = new Date(Date.now() - 31 * 86_400_000).toISOString();

  function setupTables(opts: {
    registered?: Record<string, unknown>[];
    due?: Record<string, unknown>[];
    subStatus?: string;
    subFirstPaid?: string | null;
    referrerCustomer?: string | null;
    claimSucceeds?: boolean;
    updates?: { fields: Record<string, unknown> }[];
  }) {
    state.resolvers["referrals"] = (calls) => {
      if (has(calls, "update")) {
        const fields = has(calls, "update")!.args[0] as Record<string, unknown>;
        (opts.updates ?? []).push({ fields });
        if (has(calls, "maybeSingle")) {
          return { data: opts.claimSucceeds === false ? null : { id: "ref-1" }, error: null };
        }
        return { data: null, error: null };
      }
      if (has(calls, "eq", "status")) {
        const statusValue = has(calls, "eq", "status")!.args[1];
        if (statusValue === "registered") return { data: opts.registered ?? [], error: null };
        if (statusValue === "paid") return { data: opts.due ?? [], error: null };
      }
      return { data: [], error: null };
    };
    state.resolvers["family_users"] = () => ({ data: { family_id: "fam-1" }, error: null });
    state.resolvers["family_subscriptions"] = (calls) => {
      if (has(calls, "upsert")) return { data: null, error: null };
      const wanted = (has(calls, "select")?.args[0] as string) ?? "";
      if (wanted.includes("first_paid_at")) {
        return { data: { first_paid_at: opts.subFirstPaid ?? null }, error: null };
      }
      if (wanted.includes("stripe_customer_id") && wanted.includes("status")) {
        return {
          data: { stripe_customer_id: opts.referrerCustomer ?? "cus_ref", status: "active" },
          error: null,
        };
      }
      if (wanted.includes("status")) {
        return { data: { status: opts.subStatus ?? "active" }, error: null };
      }
      return {
        data: opts.referrerCustomer === null ? null : { stripe_customer_id: opts.referrerCustomer ?? "cus_ref" },
        error: null,
      };
    };
    state.resolvers["billing_settings"] = () => ({
      data: { referral_reward_cents: 100 },
      error: null,
    });
  }

  it("does nothing without Stripe configuration", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    const result = await processReferrals();
    expect(result).toEqual({ markedPaid: 0, credited: 0, waitingCustomer: 0, failed: 0 });
    expect(state.log).toHaveLength(0);
  });

  it("marks a referral paid once the referred family has a first payment", async () => {
    const updates: { fields: Record<string, unknown> }[] = [];
    setupTables({
      registered: [{ id: "ref-1", referred_user_id: "user-novi" }],
      subFirstPaid: PAID_LONG_AGO,
      updates,
    });
    const result = await processReferrals();
    expect(result.markedPaid).toBe(1);
    expect(updates.some((u) => u.fields["status"] === "paid")).toBe(true);
  });

  it("credits the referrer after 30 paid days via a Stripe balance transaction", async () => {
    setupTables({
      due: [
        {
          id: "ref-1",
          referrer_user_id: "user-stari",
          referred_user_id: "user-novi",
          first_paid_at: PAID_LONG_AGO,
        },
      ],
      subStatus: "active",
    });
    const result = await processReferrals();
    expect(result.credited).toBe(1);
    expect(state.balanceTxs).toEqual([{ customer: "cus_ref", amount: -100 }]);
  });

  it("skips crediting while the referred subscription no longer pays", async () => {
    setupTables({
      due: [
        {
          id: "ref-1",
          referrer_user_id: "user-stari",
          referred_user_id: "user-novi",
          first_paid_at: PAID_LONG_AGO,
        },
      ],
      subStatus: "canceled",
    });
    const result = await processReferrals();
    expect(result.credited).toBe(0);
    expect(state.balanceTxs).toHaveLength(0);
  });

  it("reverts the claim when the Stripe credit fails (no double credit, no lost claim)", async () => {
    const updates: { fields: Record<string, unknown> }[] = [];
    state.balanceTxError = new Error("stripe pao");
    setupTables({
      due: [
        {
          id: "ref-1",
          referrer_user_id: "user-stari",
          referred_user_id: "user-novi",
          first_paid_at: PAID_LONG_AGO,
        },
      ],
      subStatus: "active",
      updates,
    });
    const result = await processReferrals();
    expect(result.failed).toBe(1);
    expect(result.credited).toBe(0);
    const reverted = updates.find((u) => u.fields["status"] === "paid" && u.fields["credited_at"] === null);
    expect(reverted).toBeTruthy();
  });
});
