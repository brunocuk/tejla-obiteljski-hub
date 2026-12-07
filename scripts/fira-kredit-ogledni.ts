/*
 * Ogledni racuni s Tejla kreditom za Mateju (uputa racunovotkinje, 7.12.2026.),
 * kroz PONUDA dokumente (testni mod, bez fiskalizacije):
 *   1. djelomicni popust: 7,99 EUR uz 1,00 EUR Tejla kredita -> 6,99 EUR
 *   2. kredit pokrio sve:  7,99 EUR uz 7,99 EUR Tejla kredita -> 0,00 EUR
 * Pokretanje:
 *   set -a; source ../migracija/.fira-api.env; set +a
 *   npx tsx scripts/fira-kredit-ogledni.ts [tag]
 * Ponude se nakon pregleda brisu rucno u FIRA UI (Ponude).
 */
import { buildInvoicePayload, createFiraDocument, type InvoiceJobRow } from "../src/lib/billing/fira.server";

const RUN_TAG = process.argv[2] ?? "kredit1";

const base: InvoiceJobRow = {
  id: "ogledni",
  kind: "invoice",
  stripe_invoice_id: "",
  stripe_refund_id: null,
  amount_total: 0,
  amount_full: null,
  amount_credit: 0,
  currency: "eur",
  customer_email: "bruno.cukic+fira-test@gmail.com",
  customer_name: "Ogledni Kupac",
  customer_country: "HR",
  period_start: new Date().toISOString(),
  period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
  plan_interval: "month",
  fira_document_id: null,
  fira_invoice_number: null,
};

async function createOne(label: string, job: InvoiceJobRow) {
  const payload = buildInvoicePayload(job);
  console.log(`\n== ${label} ==`);
  console.log("payload:", JSON.stringify(payload, null, 2));
  const result = await createFiraDocument(payload);
  console.log("rezultat:", JSON.stringify(result));
  if (!result.ok) process.exit(1);
}

async function main() {
  console.log("mode:", process.env.FIRA_DOCUMENT_MODE ?? "(default: ponuda)");
  await createOne("Djelomicni popust 7,99 - 1,00 = 6,99", {
    ...base,
    stripe_invoice_id: `in_KREDIT_${RUN_TAG}_a`,
    amount_total: 699,
    amount_full: 799,
    amount_credit: 100,
  });
  await createOne("Kredit pokrio sve 7,99 - 7,99 = 0,00", {
    ...base,
    stripe_invoice_id: `in_KREDIT_${RUN_TAG}_b`,
    amount_total: 0,
    amount_full: 799,
    amount_credit: 799,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
