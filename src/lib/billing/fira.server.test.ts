import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildInvoicePayload,
  buildStornoPayload,
  createFiraDocument,
  formatHrDate,
  lineItemName,
  webshopOrderIdFor,
  type InvoiceJobRow,
} from "./fira.server";

function job(overrides: Partial<InvoiceJobRow> = {}): InvoiceJobRow {
  return {
    id: "job-1",
    kind: "invoice",
    stripe_invoice_id: "in_test_1",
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
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("FIRA_API_KEY", "test-kljuc");
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("webshopOrderIdFor", () => {
  it("is deterministic and a safe JSON integer", () => {
    const a = webshopOrderIdFor("in_test_1");
    expect(webshopOrderIdFor("in_test_1")).toBe(a);
    expect(webshopOrderIdFor("in_test_2")).not.toBe(a);
    expect(Number.isSafeInteger(a)).toBe(true);
    expect(a).toBeGreaterThan(0);
  });
});

describe("payload builders", () => {
  it("builds a B2C card invoice without VAT (clause lives in FIRA settings)", () => {
    vi.stubEnv("FIRA_DOCUMENT_MODE", "fiskalni");
    const payload = buildInvoicePayload(job());
    expect(payload).toMatchObject({
      invoiceType: "FISKALNI_RAČUN",
      paymentType: "KARTICA",
      b2bClient: false,
      currency: "EUR",
      taxesIncluded: true,
      taxValue: 0,
      brutto: 7.99,
      netto: 7.99,
      webshopOrderNumber: "in_test_1",
    });
    const line = (payload["lineItems"] as Record<string, unknown>[])[0]!;
    expect(line).toMatchObject({ price: 7.99, quantity: 1, taxRate: 0 });
    expect(line["name"]).toBe("Tejla pretplata, mjesečna (od 30.11.2026. do 30.12.2026.)");
    expect(payload["billingAddress"]).toMatchObject({
      name: "Marija Marić",
      email: "kupac@example.com",
      country: "HR",
    });
  });

  it("defaults to PONUDA mode for the testing phase", () => {
    const payload = buildInvoicePayload(job());
    expect(payload["invoiceType"]).toBe("PONUDA");
  });

  it("labels yearly plans and survives missing period data", () => {
    const payload = buildInvoicePayload(
      job({ plan_interval: "year", period_start: null, period_end: null, amount_total: 6999 }),
    );
    const line = (payload["lineItems"] as Record<string, unknown>[])[0]!;
    expect(line["name"]).toBe("Tejla pretplata, godišnja");
    expect(payload["brutto"]).toBe(69.99);
  });

  it("builds a storno per the FIRA example: negative totals, quantity -1, reference in terms", () => {
    vi.stubEnv("FIRA_DOCUMENT_MODE", "fiskalni");
    const payload = buildStornoPayload(
      job({ kind: "storno", stripe_refund_id: "re_1", amount_total: 799 }),
      { fira_invoice_number: "12-F1-1" },
    );
    expect(payload).toMatchObject({
      invoiceType: "FISKALNI_STORNO_RAČUN",
      webshopOrderNumber: "in_test_1-STORNO",
      brutto: -7.99,
      netto: -7.99,
    });
    const line = (payload["lineItems"] as Record<string, unknown>[])[0]!;
    expect(line).toMatchObject({ price: 7.99, quantity: -1 });
    expect(String(payload["termsHR"])).toContain("Storno računa br. 12-F1-1");
    expect(String(payload["termsHR"])).toContain("čl. 90. st. 1.");
    expect(String(payload["internalNote"])).toContain("re_1");
  });

  it("puts the small-taxpayer clause on every invoice PDF via termsHR", () => {
    const payload = buildInvoicePayload(job());
    expect(String(payload["termsHR"])).toContain("čl. 90. st. 1. Zakona o PDV-u");
    const reissue = buildInvoicePayload(
      job({ kind: "reissue", stripe_refund_id: "re_1", amount_total: 499 }),
    );
    expect(String(reissue["termsHR"])).toContain("Novi račun za zadržani iznos");
  });

  it("shows full price, credit discount line and final amount when credit was used", () => {
    vi.stubEnv("FIRA_DOCUMENT_MODE", "fiskalni");
    const payload = buildInvoicePayload(
      job({ amount_total: 699, amount_full: 799, amount_credit: 100 }),
    );
    expect(payload).toMatchObject({ brutto: 6.99, netto: 6.99, paymentType: "KARTICA" });
    const lines = payload["lineItems"] as Record<string, unknown>[];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ price: 7.99, quantity: 1 });
    expect(lines[1]).toMatchObject({
      name: "Popust: Tejla kredit (program preporuka)",
      price: 1,
      quantity: -1,
    });
    expect(String(payload["termsHR"])).toContain("Tejla kreditom iz programa preporuka");
    expect(String(payload["termsHR"])).toContain("1,00 EUR");
  });

  it("issues a 0,00 invoice as OSTALO when credit covers everything", () => {
    vi.stubEnv("FIRA_DOCUMENT_MODE", "fiskalni");
    const payload = buildInvoicePayload(
      job({ amount_total: 0, amount_full: 799, amount_credit: 799 }),
    );
    expect(payload).toMatchObject({
      invoiceType: "FISKALNI_RAČUN",
      paymentType: "OSTALO",
      brutto: 0,
      netto: 0,
    });
    const lines = payload["lineItems"] as Record<string, unknown>[];
    expect(lines[0]).toMatchObject({ price: 7.99, quantity: 1 });
    expect(lines[1]).toMatchObject({ price: 7.99, quantity: -1 });
  });

  it("derives the full price from total + credit when amount_full is missing", () => {
    const payload = buildInvoicePayload(job({ amount_total: 699, amount_credit: 100 }));
    const lines = payload["lineItems"] as Record<string, unknown>[];
    expect(lines[0]).toMatchObject({ price: 7.99 });
    expect(payload["brutto"]).toBe(6.99);
  });

  it("carries KPD 58.29.35 on every line, including credit and storno lines", () => {
    const withCredit = buildInvoicePayload(
      job({ amount_total: 699, amount_full: 799, amount_credit: 100 }),
    );
    const lines = withCredit["lineItems"] as Record<string, unknown>[];
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line["kpdCode"]).toBe("58.29.35");
    const storno = buildStornoPayload(
      job({ kind: "storno", stripe_refund_id: "re_1" }),
      { fira_invoice_number: null },
    );
    expect((storno["lineItems"] as Record<string, unknown>[])[0]).toMatchObject({
      kpdCode: "58.29.35",
    });
  });

  it("puts the Tejla contact note on invoices and stornos", () => {
    const invoicePayload = buildInvoicePayload(job());
    expect(String(invoicePayload["termsHR"])).toContain("tejla@tejla.app");
    const stornoPayload = buildStornoPayload(
      job({ kind: "storno", stripe_refund_id: "re_1" }),
      { fira_invoice_number: null },
    );
    expect(String(stornoPayload["termsHR"])).toContain("tejla@tejla.app");
  });

  it("reissue gets its own idempotency key and order number", () => {
    const invoicePayload = buildInvoicePayload(job());
    const reissuePayload = buildInvoicePayload(
      job({ kind: "reissue", stripe_refund_id: "re_1", amount_total: 499 }),
    );
    expect(reissuePayload["webshopOrderId"]).not.toBe(invoicePayload["webshopOrderId"]);
    expect(reissuePayload["webshopOrderNumber"]).toBe("in_test_1-R");
  });
});

describe("formatHrDate", () => {
  it("formats in Europe/Zagreb", () => {
    expect(formatHrDate("2026-01-01T00:30:00.000Z")).toBe("1.1.2026.");
  });
});

describe("lineItemName", () => {
  it("falls back to monthly when the interval is unknown", () => {
    expect(lineItemName(job({ plan_interval: null, period_start: null, period_end: null }))).toBe(
      "Tejla pretplata, mjesečna",
    );
  });
});

describe("createFiraDocument", () => {
  it("returns document data on 200", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ id: 145266, invoiceNumber: "17-1-1", jir: "jir-1" }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await createFiraDocument({ invoiceType: "PONUDA" });
    expect(result).toEqual({
      ok: true,
      id: "145266",
      invoiceNumber: "17-1-1",
      jir: "jir-1",
      duplicate: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.fira.finance/api/v1/webshop/order/custom");
    expect((init.headers as Record<string, string>)["FIRA-Api-Key"]).toBe("test-kljuc");
  });

  it("treats FIRA idempotency conflict as a duplicate success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("Invoice for this order already created. This webshop order is already present.", {
          status: 400,
        }),
      ),
    );
    const result = await createFiraDocument({});
    expect(result).toMatchObject({ ok: true, duplicate: true });
  });

  it("retries once on 409 (invoice number collision)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 7 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createFiraDocument({});
    expect(result).toMatchObject({ ok: true, id: "7" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails loudly on other errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Webshop settings are incomplete", { status: 400 })));
    const result = await createFiraDocument({});
    expect(result).toMatchObject({ ok: false, status: 400 });
  });
});
