import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Obrada reda invoice_jobs s mockanim Supabaseom i FIRA fetchom. Mock baze:
 * svaki from() lanac snima pozvane metode, a rezultat daje resolver po
 * tablici koji testovi postavljaju kroz state.resolvers.
 */

type Call = { method: string; args: unknown[] };
type Entry = { table: string; calls: Call[] };

const state = {
  resolvers: {} as Record<string, (calls: Call[]) => { data: unknown; error: unknown }>,
  log: [] as Entry[],
};

const CHAIN_METHODS = [
  "select",
  "update",
  "insert",
  "eq",
  "in",
  "is",
  "not",
  "or",
  "lt",
  "gte",
  "order",
  "limit",
];

function chain(table: string) {
  const entry: Entry = { table, calls: [] };
  state.log.push(entry);
  const resolve = () => {
    const resolver = state.resolvers[table] ?? (() => ({ data: null, error: null }));
    return Promise.resolve(resolver(entry.calls));
  };
  const proxy: Record<string, unknown> = {};
  for (const method of CHAIN_METHODS) {
    proxy[method] = (...args: unknown[]) => {
      entry.calls.push({ method, args });
      return proxy;
    };
  }
  proxy["maybeSingle"] = () => {
    entry.calls.push({ method: "maybeSingle", args: [] });
    return resolve();
  };
  proxy["then"] = (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) =>
    resolve().then(onOk, onErr);
  return proxy;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (table: string) => chain(table) },
}));

const { processInvoiceJobs } = await import("./invoice-jobs.server");

function has(calls: Call[], method: string, firstArg?: unknown): boolean {
  return calls.some(
    (c) => c.method === method && (firstArg === undefined || c.args[0] === firstArg),
  );
}

function baseJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    kind: "invoice",
    status: "pending",
    attempts: 0,
    stripe_invoice_id: "in_1",
    stripe_refund_id: null,
    amount_total: 799,
    amount_full: null,
    amount_credit: 0,
    currency: "eur",
    customer_email: "kupac@example.com",
    customer_name: "Marija Marić",
    customer_country: "HR",
    period_start: "2026-11-30T09:00:00.000Z",
    period_end: "2026-12-30T09:00:00.000Z",
    plan_interval: "month",
    fira_document_id: null,
    fira_invoice_number: null,
    family_id: null,
    ...overrides,
  };
}

/** Resolver za invoice_jobs: grana po obliku upita. */
function jobsResolver(opts: {
  candidates?: Record<string, unknown>[];
  issuedDocs?: Record<string, unknown>[];
  updates?: { id: unknown; fields: Record<string, unknown> }[];
  inserts?: Record<string, unknown>[];
  zeroRows?: Record<string, unknown>[];
}) {
  return (calls: Call[]) => {
    if (has(calls, "insert")) {
      const row = calls.find((c) => c.method === "insert")!.args[0] as Record<string, unknown>;
      (opts.inserts ?? []).push(row);
      return { data: null, error: null };
    }
    if (has(calls, "update")) {
      const fields = calls.find((c) => c.method === "update")!.args[0] as Record<string, unknown>;
      const idEq = calls.find((c) => c.method === "eq" && c.args[0] === "id");
      (opts.updates ?? []).push({ id: idEq?.args[1], fields });
      /* claim (update + maybeSingle) mora vratiti red da obrada krene */
      return { data: { id: idEq?.args[1] }, error: null };
    }
    if (has(calls, "or")) return { data: opts.candidates ?? [], error: null };
    if (has(calls, "select", "id, fira_document_id, fira_invoice_number, fira_jir, customer_email")) {
      return { data: opts.zeroRows ?? [], error: null };
    }
    if (has(calls, "eq", "stripe_invoice_id")) return { data: opts.issuedDocs ?? [], error: null };
    if (has(calls, "select", "kind, amount_total, customer_country")) {
      return { data: [], error: null };
    }
    return { data: [], error: null };
  };
}

beforeEach(() => {
  state.log.length = 0;
  state.resolvers = {};
  vi.stubEnv("FIRA_ENABLED", "true");
  vi.stubEnv("FIRA_API_KEY", "test-kljuc");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("processInvoiceJobs", () => {
  it("is a no-op while FIRA is disabled", async () => {
    vi.stubEnv("FIRA_ENABLED", "false");
    const result = await processInvoiceJobs();
    expect(result.processed).toBe(0);
    expect(state.log).toHaveLength(0);
  });

  it("issues an invoice job and stores FIRA document data", async () => {
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({ candidates: [baseJob()], updates });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ id: 42, invoiceNumber: "1-F1-1", jir: null }), {
          status: 200,
        }),
      ),
    );

    const result = await processInvoiceJobs();
    expect(result.processed).toBe(1);
    expect(result.issued).toEqual(["job-1"]);
    const issuedUpdate = updates.find((u) => u.fields["status"] === "issued");
    expect(issuedUpdate).toBeTruthy();
    expect(issuedUpdate!.fields).toMatchObject({
      fira_document_id: "42",
      fira_invoice_number: "1-F1-1",
    });
  });

  it("marks the job failed and counts the attempt when FIRA rejects it", async () => {
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({ candidates: [baseJob()], updates });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("greska", { status: 500 })));

    const result = await processInvoiceJobs();
    expect(result.failed).toHaveLength(1);
    const failedUpdate = updates.find((u) => u.fields["status"] === "failed");
    expect(failedUpdate!.fields).toMatchObject({ attempts: 1 });
    expect(String(failedUpdate!.fields["last_error"])).toContain("500");
  });

  it("keeps a storno waiting until the original document is issued", async () => {
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      candidates: [baseJob({ id: "job-s", kind: "storno", stripe_refund_id: "re_1" })],
      issuedDocs: [],
      updates,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await processInvoiceJobs();
    expect(result.waiting).toEqual(["job-s"]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updates.some((u) => u.fields["status"] === "pending")).toBe(true);
  });

  it("issues a storno and enqueues a reissue for the retained amount", async () => {
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    const inserts: Record<string, unknown>[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      candidates: [
        baseJob({ id: "job-s", kind: "storno", stripe_refund_id: "re_1", amount_total: 300 }),
      ],
      issuedDocs: [
        baseJob({
          id: "job-orig",
          status: "issued",
          amount_total: 799,
          fira_document_id: "42",
          fira_invoice_number: "1-F1-1",
        }),
      ],
      updates,
      inserts,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: 43 }), { status: 200 })),
    );

    const result = await processInvoiceJobs();
    expect(result.issued).toEqual(["job-s"]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      kind: "reissue",
      stripe_invoice_id: "in_1",
      stripe_refund_id: "re_1",
      amount_total: 499,
      customer_email: "kupac@example.com",
      plan_interval: "month",
    });
  });

  it("reissue after a partial refund inherits the credit line of the original invoice", async () => {
    const inserts: Record<string, unknown>[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      candidates: [
        baseJob({ id: "job-s", kind: "storno", stripe_refund_id: "re_1", amount_total: 300 }),
      ],
      issuedDocs: [
        baseJob({
          id: "job-orig",
          status: "issued",
          amount_total: 699,
          amount_full: 799,
          amount_credit: 100,
          fira_document_id: "42",
          fira_invoice_number: "1-F1-1",
        }),
      ],
      inserts,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: 44 }), { status: 200 })),
    );

    await processInvoiceJobs();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      kind: "reissue",
      amount_total: 399,
      amount_full: 499,
      amount_credit: 100,
    });
  });

  it("does not enqueue a reissue after a full refund", async () => {
    const inserts: Record<string, unknown>[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      candidates: [
        baseJob({ id: "job-s", kind: "storno", stripe_refund_id: "re_1", amount_total: 799 }),
      ],
      issuedDocs: [
        baseJob({ id: "job-orig", status: "issued", amount_total: 799, fira_document_id: "42" }),
      ],
      inserts,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: 44 }), { status: 200 })),
    );

    const result = await processInvoiceJobs();
    expect(result.issued).toEqual(["job-s"]);
    expect(inserts).toHaveLength(0);
  });

  it("treats a FIRA duplicate (already created) as issued", async () => {
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({ candidates: [baseJob()], updates });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("Invoice for this order already created.", { status: 400 }),
      ),
    );

    const result = await processInvoiceJobs();
    expect(result.issued).toEqual(["job-1"]);
    expect(updates.some((u) => u.fields["status"] === "issued")).toBe(true);
  });

  it("emails a fiscalized 0,00 invoice exactly once with the PDF attached", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("FIRA_DOCUMENT_MODE", "fiskalni");
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      updates,
      zeroRows: [
        {
          id: "job-0",
          fira_document_id: "555",
          fira_invoice_number: "3-TEJLA-1",
          fira_jir: "jir-3",
          customer_email: "kupac@example.com",
        },
      ],
    });
    const sent: { url: string; init?: RequestInit | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url, init });
        if (String(url).includes("/erp/invoice/555/pdf")) {
          return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
        }
        return new Response("{}", { status: 200 });
      }),
    );

    const result = await processInvoiceJobs();
    expect(result.zeroInvoicesEmailed).toBe(1);

    const resend = sent.find((c) => String(c.url).includes("api.resend.com"))!;
    const body = JSON.parse(resend.init!.body as string);
    expect(body.to).toEqual(["kupac@example.com"]);
    expect(body.subject).toBe("Tvoj račun za Tejlu iznosi 0,00 €");
    expect(body.text).toContain("0,00 €");
    expect(body.attachments[0].filename).toContain("tejla-racun-3-TEJLA-1");
    expect(body.attachments[0].content.length).toBeGreaterThan(0);

    expect(updates.some((u) => u.id === "job-0" && u.fields["customer_emailed_at"])).toBe(true);

    /* u fiskalnom modu upit trazi jir (kupac dobiva fiskalizirani racun) */
    const zeroQuery = state.log.find((e) =>
      e.table === "invoice_jobs" &&
      e.calls.some(
        (c) =>
          c.method === "select" &&
          c.args[0] === "id, fira_document_id, fira_invoice_number, fira_jir, customer_email",
      ),
    )!;
    expect(
      zeroQuery.calls.some((c) => c.method === "not" && c.args[0] === "fira_jir"),
    ).toBe(true);
  });

  it("leaves the 0,00 job unmarked when the PDF cannot be fetched", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const updates: { id: unknown; fields: Record<string, unknown> }[] = [];
    state.resolvers["invoice_jobs"] = jobsResolver({
      updates,
      zeroRows: [
        {
          id: "job-0",
          fira_document_id: "555",
          fira_invoice_number: null,
          fira_jir: null,
          customer_email: "kupac@example.com",
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("ne", { status: 404 })),
    );
    const result = await processInvoiceJobs();
    expect(result.zeroInvoicesEmailed).toBe(0);
    expect(updates.some((u) => u.fields["customer_emailed_at"])).toBe(false);
  });

  it("skips the zero-invoice mail pass without a Resend key", async () => {
    state.resolvers["invoice_jobs"] = jobsResolver({ zeroRows: [] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await processInvoiceJobs();
    expect(result.zeroInvoicesEmailed).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

});
