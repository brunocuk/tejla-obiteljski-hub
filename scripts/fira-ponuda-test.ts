/*
 * Jednokratni test FIRA integracije kroz PONUDA dokumente (preporuka FIRA
 * podrske prije prelaska na fiskalne racune). Pokretanje:
 *   set -a; source ../migracija/.fira-api.env; set +a
 *   npx tsx scripts/fira-ponuda-test.ts
 * Kreira 2 ponude (racun + storno oblik) u FIRA-i i provjerava idempotenciju;
 * ponude se nakon pregleda brisu rucno u FIRA UI (Ponude).
 */
import {
  buildInvoicePayload,
  buildStornoPayload,
  createFiraDocument,
  type InvoiceJobRow,
} from "../src/lib/billing/fira.server";

const RUN_TAG = process.argv[2] ?? "proba1";

const job: InvoiceJobRow = {
  id: "test",
  kind: "invoice",
  stripe_invoice_id: `in_TEST_${RUN_TAG}`,
  stripe_refund_id: null,
  amount_total: 799,
  amount_full: null,
  amount_credit: 0,
  currency: "eur",
  customer_email: "bruno.cukic+fira-test@gmail.com",
  customer_name: "Testni Kupac",
  customer_country: "HR",
  period_start: new Date().toISOString(),
  period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
  plan_interval: "month",
  fira_document_id: null,
  fira_invoice_number: null,
};

async function main() {
  console.log("mode:", process.env.FIRA_DOCUMENT_MODE ?? "(default: ponuda)");

  const payload = buildInvoicePayload(job);
  console.log("payload:", JSON.stringify(payload, null, 2));
  const first = await createFiraDocument(payload);
  console.log("1. kreiranje:", JSON.stringify(first));
  if (!first.ok) process.exit(1);

  const second = await createFiraDocument(payload);
  console.log("2. isti payload (idempotencija):", JSON.stringify(second));

  const stornoJob: InvoiceJobRow = {
    ...job,
    kind: "storno",
    stripe_refund_id: `re_TEST_${RUN_TAG}`,
    amount_total: 300,
  };
  const stornoPayload = buildStornoPayload(stornoJob, {
    fira_invoice_number: first.ok && !first.duplicate ? first.invoiceNumber : null,
  });
  console.log("storno payload:", JSON.stringify(stornoPayload, null, 2));
  const storno = await createFiraDocument(stornoPayload);
  console.log("3. storno oblik:", JSON.stringify(storno));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
