import { createHash } from "node:crypto";

/**
 * FIRA Webshop/ERP API klijent (Faza 3). Workflow potvrdila racunovotkinja
 * Ivana Markovic 27.11.2026. (docs/fira/workflow-za-racunovodu-ODGOVORI):
 *   * fiskalni racun NAKON uspjesne naplate, nacin placanja KARTICA
 *     (gotovinski promet -> fiskalizacija obvezna), b2bClient false (B2C)
 *   * obrt izvan sustava PDV-a: taxRate 0, brutto == netto, klauzula
 *     cl. 90. st. 1. Zakona o PDV-u (tekst klauzule zivi u FIRA postavkama
 *     SME-a, ne u payloadu)
 *   * povrat: storno + novi ispravan racun, nikad ispravak
 *
 * FIRA_DOCUMENT_MODE upravlja vrstom dokumenta:
 *   'ponuda'   -> PONUDA, bez fiskalizacije i maila kupcu (testna faza,
 *                 preporuka FIRA podrske; storno se u njoj prikazuje kao
 *                 PONUDA s negativnim iznosom, cisto radi proboja toka)
 *   'fiskalni' -> FISKALNI_RACUN / FISKALNI_STORNO_RACUN (produkcija)
 * Fiskalizacija se dogadja u samom zahtjevu: jir != null znaci fiskalizirano,
 * jir null uz 200 znaci da CIS nije bio dostupan i FIRA retrya 48 h.
 */

export type FiraDocumentMode = "ponuda" | "fiskalni";

export function firaEnabled(): boolean {
  return process.env["FIRA_ENABLED"] === "true";
}

export function firaConfigured(): boolean {
  return Boolean(process.env["FIRA_API_KEY"]);
}

export function firaDocumentMode(): FiraDocumentMode {
  return process.env["FIRA_DOCUMENT_MODE"] === "fiskalni" ? "fiskalni" : "ponuda";
}

function firaApiBase(): string {
  return (process.env["FIRA_API_BASE"] ?? "https://app.fira.finance").replace(/\/+$/, "");
}

/**
 * Deterministicki webshopOrderId iz Stripe ID-a: FIRA ga koristi kao svoj
 * idempotencijski kljuc (drugi POST s istim ID-em -> 400 "already created"),
 * drugi sloj zastite uz nas invoice_jobs red. 48 bita da stane u JSON broj.
 */
export function webshopOrderIdFor(stripeId: string): number {
  const digest = createHash("sha256").update(stripeId).digest();
  return digest.readUIntBE(0, 6);
}

function toEur(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

/** "30.11.2026." u Europe/Zagreb, za opis razdoblja na stavci. */
export function formatHrDate(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("hr-HR", {
    timeZone: "Europe/Zagreb",
    day: "numeric",
    month: "numeric",
    year: "numeric",
  }).formatToParts(d);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return `${get("day")}.${get("month")}.${get("year")}.`;
}

/** Lokalno vrijeme bez zone, oblik iz FIRA primjera: 2026-05-15T14:32:00 */
function firaTimestamp(date: Date): string {
  const sv = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return sv.replace(" ", "T");
}

export type InvoiceJobRow = {
  id: string;
  kind: "invoice" | "storno" | "reissue";
  stripe_invoice_id: string;
  stripe_refund_id: string | null;
  amount_total: number;
  amount_full: number | null;
  amount_credit: number | null;
  currency: string;
  customer_email: string | null;
  customer_name: string | null;
  customer_country: string | null;
  period_start: string | null;
  period_end: string | null;
  plan_interval: string | null;
  fira_document_id: string | null;
  fira_invoice_number: string | null;
};

export function lineItemName(job: InvoiceJobRow): string {
  const interval = job.plan_interval === "year" ? "godišnja" : "mjesečna";
  const period =
    job.period_start && job.period_end
      ? ` (od ${formatHrDate(job.period_start)} do ${formatHrDate(job.period_end)})`
      : "";
  return `Tejla pretplata, ${interval}${period}`;
}

type FiraPayload = Record<string, unknown>;

/* Tekst na PDF-u (termsHR): obrt je izvan sustava PDV-a, klauzula po uputi
   racunovotkinje (cl. 90. st. 1., potvrdjeno 27.11.2026.). */
export const PDV_KLAUZULA =
  "Porez na dodanu vrijednost nije obračunat temeljem čl. 90. st. 1. Zakona o PDV-u (mali porezni obveznik).";

/* Dokumenti nose brend obrta (HAJDI), pa Tejlin kontakt ide u napomenu
   svakog dokumenta (Matejina uputa, 7.12.2026.). */
export const TEJLA_KONTAKT = "Tejla, obiteljski organizator · tejla.app · kontakt: tejla@tejla.app";

/* KPD 2025 sifra za SaaS pretplatu: 58.29.35 "Aplikacije za opcu poslovnu
   produktivnost i za kucnu uporabu, na internetu" (Matejina uputa,
   23.12.2026.). Na B2C fiskalnom racunu je informativna, na e-racunu
   (B2B/B2G) obavezna na SVAKOJ stavci (pravilo HR-BR-25), zato ide i na
   kreditnu i na storno stavku. */
export const KPD_SIFRA = "58.29.35";

function billingAddress(job: InvoiceJobRow): Record<string, unknown> {
  const address: Record<string, unknown> = {
    name: job.customer_name || job.customer_email || "Kupac",
  };
  if (job.customer_email) address["email"] = job.customer_email;
  if (job.customer_country) address["country"] = job.customer_country;
  return address;
}

/**
 * Racun (invoice) ili novi ispravan racun nakon djelomicnog storna (reissue).
 * Uz iskoristeni Tejla kredit (program preporuka) racun po uputi
 * racunovotkinje iskazuje punu cijenu, popust iz kredita kao stavku s
 * quantity -1 i konacni iznos; izdaje se i kad kredit pokrije sve (0,00 EUR).
 * Kod 0,00 nema tijeka novca, pa nacin placanja ide kao OSTALO (uputa
 * racunovotkinje Ivane Markovic kroz Matejin mail 11.12.2026.; OpenAPI spec
 * OSTALO ne navodi u enumu, ali API ga prima i sprema, provjereno probom
 * 11.12. na Ponudi br. 8). U zavrsnom fiskalnom testu provjeriti i da FIRA
 * takav racun maila kupcu (prekidaci su po nacinu placanja, za OSTALO nije
 * dokumentiran).
 */
export function buildInvoicePayload(job: InvoiceJobRow, now = new Date()): FiraPayload {
  const mode = firaDocumentMode();
  const amount = toEur(job.amount_total);
  const credit = Math.max(0, job.amount_credit ?? 0);
  const fullAmount = toEur(job.amount_full ?? job.amount_total + credit);
  const idempotencyKey =
    job.kind === "reissue" ? `reissue:${job.stripe_refund_id}` : job.stripe_invoice_id;
  const orderNumber =
    job.kind === "reissue" ? `${job.stripe_invoice_id}-R` : job.stripe_invoice_id;

  const terms = [PDV_KLAUZULA];
  if (job.kind === "reissue") {
    terms.push(`Novi račun za zadržani iznos nakon storna (povrat ${job.stripe_refund_id ?? ""}).`);
  }
  if (credit > 0) {
    const creditHr = toEur(credit).toFixed(2).replace(".", ",");
    terms.push(`Popust je plaćen Tejla kreditom iz programa preporuka u iznosu ${creditHr} EUR.`);
  }
  terms.push(TEJLA_KONTAKT);

  const lineItems: Record<string, unknown>[] = [
    {
      name: lineItemName(job),
      price: fullAmount,
      quantity: 1,
      unit: "kom",
      taxRate: 0,
      kpdCode: KPD_SIFRA,
    },
  ];
  if (credit > 0) {
    lineItems.push({
      name: "Popust: Tejla kredit (program preporuka)",
      price: toEur(credit),
      quantity: -1,
      unit: "kom",
      taxRate: 0,
      kpdCode: KPD_SIFRA,
    });
  }

  return {
    webshopOrderId: webshopOrderIdFor(idempotencyKey),
    webshopOrderNumber: orderNumber,
    invoiceType: mode === "fiskalni" ? "FISKALNI_RAČUN" : "PONUDA",
    paymentType: job.amount_total === 0 ? "OSTALO" : "KARTICA",
    b2bClient: false,
    currency: "EUR",
    taxesIncluded: true,
    createdAt: firaTimestamp(now),
    billingAddress: billingAddress(job),
    /* Izvan sustava PDV-a: nema poreza, brutto == netto. */
    taxValue: 0,
    brutto: amount,
    netto: amount,
    termsHR: terms.join(" "),
    lineItems,
  };
}

/**
 * Storno izvornog dokumenta (puni ili djelomicni povrat; iznos je iznos
 * povrata). Po FIRA specu (openapi-spec-full.yaml): storno je SAMOSTALAN
 * dokument, iznosi se salju kako jesu a predznak se forsira negativan;
 * primjer salje pozitivnu cijenu uz quantity -1. Referenca na izvorni racun
 * NIJE strukturna: ide na PDF kroz termsHR, interno kroz internalNote.
 * U ponuda modu storno je PONUDA (vjezba toka bez fiskalizacije).
 */
export function buildStornoPayload(
  job: InvoiceJobRow,
  original: { fira_invoice_number: string | null },
  now = new Date(),
): FiraPayload {
  const mode = firaDocumentMode();
  const amount = toEur(job.amount_total);
  const reference = original.fira_invoice_number ?? job.stripe_invoice_id;
  return {
    webshopOrderId: webshopOrderIdFor(`storno:${job.stripe_refund_id}`),
    webshopOrderNumber: `${job.stripe_invoice_id}-STORNO`,
    invoiceType: mode === "fiskalni" ? "FISKALNI_STORNO_RAČUN" : "PONUDA",
    paymentType: "KARTICA",
    b2bClient: false,
    currency: "EUR",
    taxesIncluded: true,
    createdAt: firaTimestamp(now),
    internalNote: `Storno zbog Stripe povrata ${job.stripe_refund_id ?? ""} (invoice ${job.stripe_invoice_id})`,
    billingAddress: billingAddress(job),
    taxValue: 0,
    brutto: -amount,
    netto: -amount,
    termsHR: `Storno računa br. ${reference} zbog povrata. ${PDV_KLAUZULA} ${TEJLA_KONTAKT}`,
    lineItems: [
      {
        name: `Storno: ${lineItemName(job)}`,
        price: amount,
        quantity: -1,
        unit: "kom",
        taxRate: 0,
        kpdCode: KPD_SIFRA,
      },
    ],
  };
}

export type FiraDocumentResult =
  | { ok: true; id: string; invoiceNumber: string | null; jir: string | null; duplicate: boolean }
  | { ok: false; status: number; error: string };

/**
 * POST /api/v1/webshop/order/custom. 400 "already created" tretiramo kao
 * uspjeh bez ID-a (idempotencijski sudar znaci da je dokument vec nastao);
 * 409 (sudar broja racuna) se jednom ponovi s istim zahtjevom.
 */
export async function createFiraDocument(payload: FiraPayload): Promise<FiraDocumentResult> {
  const key = process.env["FIRA_API_KEY"];
  if (!key) return { ok: false, status: 0, error: "FIRA_API_KEY nije postavljen" };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(`${firaApiBase()}/api/v1/webshop/order/custom`, {
      method: "POST",
      headers: { "FIRA-Api-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.status === 409 && attempt === 0) continue;

    const text = await res.text();
    if (res.ok) {
      let parsed: { id?: number | string; invoiceNumber?: string; jir?: string | null } = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, status: res.status, error: "FIRA odgovor nije JSON" };
      }
      if (parsed.id === undefined || parsed.id === null) {
        return { ok: false, status: res.status, error: "FIRA odgovor bez id polja" };
      }
      return {
        ok: true,
        id: String(parsed.id),
        invoiceNumber: parsed.invoiceNumber ?? null,
        jir: parsed.jir ?? null,
        duplicate: false,
      };
    }

    if (res.status === 400 && text.includes("already created")) {
      return { ok: true, id: "", invoiceNumber: null, jir: null, duplicate: true };
    }
    return { ok: false, status: res.status, error: text.slice(0, 300) };
  }
  return { ok: false, status: 409, error: "Sudar broja racuna i nakon ponavljanja" };
}

/**
 * Status fiskalizacije za dokumente koji su nastali bez jir-a (CIS pad):
 * GET /erp/invoice/{id}. Trazi ukljuceno "Dozvoli dohvat podataka" na
 * integraciji; bez toga vraca 403 i preskacemo (FIRA ionako sama retrya).
 */
/**
 * PDF dokumenta za slanje kupcu iz naseg sustava. FIRA fiskalne racune s
 * nacinom placanja OSTALO (0,00 EUR) NE maila (potvrda podrske 11.12.2026.),
 * pa ih app salje sam. Trazi ukljuceno "Dozvoli dohvat podataka".
 */
export async function fetchFiraPdf(documentId: string): Promise<Uint8Array | null> {
  const key = process.env["FIRA_API_KEY"];
  if (!key) return null;
  const res = await fetch(`${firaApiBase()}/api/v1/webshop/erp/invoice/${documentId}/pdf`, {
    headers: { "FIRA-Api-Key": key },
  });
  if (!res.ok) return null;
  return new Uint8Array(await res.arrayBuffer());
}

export async function fetchFiraJir(documentId: string): Promise<string | null> {
  const key = process.env["FIRA_API_KEY"];
  if (!key) return null;
  const res = await fetch(`${firaApiBase()}/api/v1/webshop/erp/invoice/${documentId}`, {
    headers: { "FIRA-Api-Key": key },
  });
  if (!res.ok) return null;
  try {
    const parsed = (await res.json()) as { jir?: string | null };
    return parsed.jir ?? null;
  } catch {
    return null;
  }
}
