import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  buildInvoicePayload,
  buildStornoPayload,
  createFiraDocument,
  fetchFiraJir,
  fetchFiraPdf,
  firaConfigured,
  firaDocumentMode,
  firaEnabled,
  type InvoiceJobRow,
} from "./fira.server";

/**
 * Obrada reda invoice_jobs (Faza 3): webhook puni red uz svaku uspjesnu
 * naplatu/povrat, cron hook zove processInvoiceJobs. Redoslijed po poslu:
 *   invoice  -> FIRA racun (ili PONUDA u testnom modu)
 *   storno   -> ceka da je izvorni dokument izdan, pa storno; kod
 *               djelomicnog povrata nakon storna ubacuje 'reissue' posao
 *               za zadrzani iznos (racunovotkinja: nikad ispravak racuna,
 *               uvijek storno + novi ispravan racun)
 *   reissue  -> novi racun za zadrzani iznos
 * Neuspjeh: attempts+1 i status 'failed' (sljedeci krug ponavlja); nakon
 * ALERT_AT pokusaja ide upozorenje administratorima. Uplata se nikad ne
 * vraca zbog tehnickog zastoja, racun se izdaje naknadno.
 */

const MAX_ATTEMPTS = 8;
const ALERT_AT = 3;
/* 'processing' stariji od ovoga smatra se srusenim pokusajem i preuzima se. */
const STALE_PROCESSING_MS = 15 * 60 * 1000;

/* Pragovi za pracenje (racunovotkinja, pitanja 6 i 7): ulazak u sustav PDV-a
   i OSS prag za prekogranicne B2C digitalne usluge. Iznosi u centima. */
const VAT_THRESHOLD_CENTS = 60_000_00;
const OSS_THRESHOLD_CENTS = 10_000_00;

type JobRow = InvoiceJobRow & { status: string; attempts: number };

export type ProcessResult = {
  processed: number;
  issued: string[];
  waiting: string[];
  failed: { id: string; error: string }[];
  zeroInvoicesEmailed: number;
  thresholds: {
    promet_eur: number;
    pdv_prag_postotak: number;
    oss_eur: number;
    oss_prag_postotak: number;
  } | null;
};

export async function processInvoiceJobs(limit = 10): Promise<ProcessResult> {
  const result: ProcessResult = {
    processed: 0,
    issued: [],
    waiting: [],
    failed: [],
    zeroInvoicesEmailed: 0,
    thresholds: null,
  };
  if (!firaEnabled() || !firaConfigured()) return result;

  const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS).toISOString();
  const { data: candidates, error } = await supabaseAdmin
    .from("invoice_jobs")
    .select("*")
    .or(`status.in.(pending,failed),and(status.eq.processing,updated_at.lt.${staleBefore})`)
    .lt("attempts", MAX_ATTEMPTS)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) {
    console.error("[fira] JOBS_SELECT_FAILED", error.code);
    return result;
  }

  for (const job of (candidates ?? []) as unknown as JobRow[]) {
    const claimed = await claimJob(job);
    if (!claimed) continue;
    result.processed += 1;
    try {
      const outcome = await processOne(job);
      if (outcome === "waiting") {
        /* Izvorni dokument jos nije izdan: vrati u pending bez trosenja pokusaja. */
        await updateJob(job.id, { status: "pending" });
        result.waiting.push(job.id);
      } else {
        result.issued.push(job.id);
      }
    } catch (err) {
      const message = (err as Error).message.slice(0, 500);
      const attempts = job.attempts + 1;
      await updateJob(job.id, { status: "failed", attempts, last_error: message });
      result.failed.push({ id: job.id, error: message });
      console.error("[fira] JOB_FAILED", job.id, job.kind, `attempt=${attempts}`, message);
      if (attempts === ALERT_AT) await alertAdmins(job, message);
    }
  }

  await pollMissingJirs();
  result.zeroInvoicesEmailed = await emailZeroInvoices();
  result.thresholds = await computeThresholds();
  return result;
}

/**
 * Racuni od 0,00 EUR idu s nacinom placanja OSTALO, a FIRA takve kupcu NE
 * maila (potvrda podrske 11.12.2026.; prekidaci postoje samo za karticu,
 * gotovinu i transakcijski). Fallback po njihovoj uputi: PDF se dohvati
 * kroz API i posalje iz naseg sustava. customer_emailed_at cuva "tocno
 * jednom"; u fiskalnom modu se ceka jir (kupac dobiva fiskalizirani racun,
 * dokumente bez jir-a pokupi sljedeci krug nakon pollMissingJirs).
 */
async function emailZeroInvoices(): Promise<number> {
  if (!process.env["RESEND_API_KEY"]) return 0;
  let query = supabaseAdmin
    .from("invoice_jobs")
    .select("id, fira_document_id, fira_invoice_number, fira_jir, customer_email")
    .in("kind", ["invoice", "reissue"])
    .eq("status", "issued")
    .eq("amount_total", 0)
    .is("customer_emailed_at", null)
    .not("customer_email", "is", null)
    .not("fira_document_id", "is", null)
    .limit(10);
  if (firaDocumentMode() === "fiskalni") {
    query = query.not("fira_jir", "is", null);
  }
  const { data, error } = await query;
  if (error) {
    console.error("[fira] ZERO_EMAIL_SELECT_FAILED", error.code);
    return 0;
  }

  let sent = 0;
  for (const row of data ?? []) {
    const pdf = await fetchFiraPdf(row.fira_document_id as string);
    if (!pdf) {
      console.error("[fira] ZERO_EMAIL_PDF_MISSING", row.id);
      continue; /* sljedeci krug ponavlja */
    }
    const ok = await sendZeroInvoiceEmail(
      row.customer_email as string,
      (row.fira_invoice_number as string | null) ?? null,
      pdf,
    );
    if (!ok) continue;
    await updateJob(row.id as string, { customer_emailed_at: new Date().toISOString() });
    sent += 1;
  }
  return sent;
}

async function sendZeroInvoiceEmail(
  email: string,
  invoiceNumber: string | null,
  pdf: Uint8Array,
): Promise<boolean> {
  /* Kopija: Matejin predlozak br. 18 (konacni tekstovi, 14.12.2026.). */
  const subject = "Tvoj račun za Tejlu iznosi 0,00 €";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env["RESEND_API_KEY"]}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [email],
        subject,
        text: [
          "Bok!",
          "",
          "Tvoj Tejla kredit pokrio je cijeli iznos pretplate za ovo razdoblje. Konačni iznos računa je 0,00 € i s kartice ti ništa nije naplaćeno.",
          "",
          "Račun je u prilogu. Hvala ti što preporučuješ Tejlu!",
          "",
          "Ako imaš pitanje o računu ili kreditu, piši nam na tejla@tejla.app.",
          "",
          "Lijep pozdrav,",
          "Tejla",
        ].join("\n"),
        attachments: [
          {
            filename: `tejla-racun-${(invoiceNumber ?? "dokument").replaceAll("/", "-")}.pdf`,
            content: Buffer.from(pdf).toString("base64"),
          },
        ],
      }),
    });
    if (!res.ok) {
      console.error("[fira] ZERO_EMAIL_SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[fira] ZERO_EMAIL_SEND_FAILED", (err as Error).message);
    return false;
  }
}

async function claimJob(job: JobRow): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("invoice_jobs")
    .update({ status: "processing", updated_at: new Date().toISOString() })
    .eq("id", job.id)
    .eq("status", job.status)
    .select("id")
    .maybeSingle();
  return Boolean(data);
}

async function updateJob(id: string, fields: Record<string, unknown>): Promise<void> {
  await supabaseAdmin
    .from("invoice_jobs")
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", id);
}

async function processOne(job: JobRow): Promise<"issued" | "waiting"> {
  if (job.kind === "storno") return processStorno(job);

  const payload = buildInvoicePayload(job);
  const created = await createFiraDocument(payload);
  if (!created.ok) throw new Error(`FIRA ${created.status}: ${created.error}`);
  await updateJob(job.id, {
    status: "issued",
    fira_document_id: created.duplicate ? job.fira_document_id : created.id,
    fira_invoice_number: created.invoiceNumber,
    fira_jir: created.jir,
    last_error: null,
  });
  return "issued";
}

async function processStorno(job: JobRow): Promise<"issued" | "waiting"> {
  /* Storno gadja ZADNJI izdani dokument za taj Stripe invoice (izvorni racun,
     ili reissue ako je vec bilo djelomicnog povrata). */
  const { data: issuedDocs } = await supabaseAdmin
    .from("invoice_jobs")
    .select("*")
    .eq("stripe_invoice_id", job.stripe_invoice_id)
    .in("kind", ["invoice", "reissue"])
    .eq("status", "issued")
    .order("created_at", { ascending: false });

  const target = (issuedDocs ?? [])[0] as JobRow | undefined;
  if (!target) return "waiting";

  const created = await createFiraDocument(
    buildStornoPayload(
      { ...job, period_start: target.period_start, period_end: target.period_end, plan_interval: target.plan_interval },
      { fira_invoice_number: target.fira_invoice_number },
    ),
  );
  if (!created.ok) throw new Error(`FIRA storno ${created.status}: ${created.error}`);
  await updateJob(job.id, {
    status: "issued",
    fira_document_id: created.duplicate ? job.fira_document_id : created.id,
    fira_invoice_number: created.invoiceNumber,
    fira_jir: created.jir,
    last_error: null,
  });

  await enqueueReissueIfPartial(job, target);
  return "issued";
}

/**
 * Djelomicni povrat: nakon storna ide novi racun za zadrzani iznos.
 * Kredit s izvornog racuna se ne vraca na karticu, pa novi racun nasljedjuje
 * istu kreditnu stavku (puna cijena = zadrzano + kredit).
 */
async function enqueueReissueIfPartial(storno: JobRow, target: JobRow): Promise<void> {
  const remainder = target.amount_total - storno.amount_total;
  if (remainder <= 0) return;
  const credit = Math.max(0, target.amount_credit ?? 0);
  const { error } = await supabaseAdmin.from("invoice_jobs").insert({
    kind: "reissue",
    family_id: (target as unknown as { family_id?: string | null }).family_id ?? null,
    stripe_invoice_id: storno.stripe_invoice_id,
    stripe_refund_id: storno.stripe_refund_id,
    amount_total: remainder,
    amount_full: remainder + credit,
    amount_credit: credit,
    currency: storno.currency,
    customer_email: target.customer_email,
    customer_name: target.customer_name,
    customer_country: target.customer_country,
    period_start: target.period_start,
    period_end: target.period_end,
    plan_interval: target.plan_interval,
  });
  /* 23505 = reissue za ovaj refund vec postoji (ponovljena obrada), u redu. */
  if (error && error.code !== "23505") {
    console.error("[fira] REISSUE_ENQUEUE_FAILED", storno.id, error.code);
  }
}

/** Dokumenti izdani bez jir-a (CIS pad): povuci status dok FIRA retrya. */
async function pollMissingJirs(): Promise<void> {
  if (firaDocumentMode() !== "fiskalni") return;
  const { data } = await supabaseAdmin
    .from("invoice_jobs")
    .select("id, fira_document_id")
    .eq("status", "issued")
    .is("fira_jir", null)
    .not("fira_document_id", "is", null)
    .limit(10);
  for (const row of data ?? []) {
    const jir = await fetchFiraJir(row.fira_document_id as string);
    if (jir) await updateJob(row.id as string, { fira_jir: jir });
  }
}

/**
 * Kumulativni promet tekuce godine za pragove: PDV 60.000 EUR (ukupno) i
 * OSS 10.000 EUR (B2C kupci izvan HR). Racuna se iz izdanih poslova:
 * invoice + reissue - storno. Iznad 80% ide glasno upozorenje u log.
 */
async function computeThresholds(): Promise<ProcessResult["thresholds"]> {
  const yearStart = `${new Date().getFullYear()}-01-01T00:00:00Z`;
  const { data, error } = await supabaseAdmin
    .from("invoice_jobs")
    .select("kind, amount_total, customer_country")
    .eq("status", "issued")
    .gte("created_at", yearStart);
  if (error || !data) return null;

  let total = 0;
  let oss = 0;
  for (const row of data as unknown as { kind: string; amount_total: number; customer_country: string | null }[]) {
    const signed = row.kind === "storno" ? -row.amount_total : row.amount_total;
    total += signed;
    if (row.customer_country && row.customer_country !== "HR") oss += signed;
  }

  const thresholds = {
    promet_eur: Number((total / 100).toFixed(2)),
    pdv_prag_postotak: Math.round((total / VAT_THRESHOLD_CENTS) * 100),
    oss_eur: Number((oss / 100).toFixed(2)),
    oss_prag_postotak: Math.round((oss / OSS_THRESHOLD_CENTS) * 100),
  };
  if (thresholds.pdv_prag_postotak >= 80) {
    console.error("[fira-prag] PDV prag 60k:", thresholds.pdv_prag_postotak, "%");
  }
  if (thresholds.oss_prag_postotak >= 80) {
    console.error("[fira-prag] OSS prag 10k:", thresholds.oss_prag_postotak, "%");
  }
  return thresholds;
}

/** Upozorenje administratorima nakon ponovljenih neuspjeha (workflow t. 7). */
async function alertAdmins(job: JobRow, message: string): Promise<void> {
  console.error("[fira-alert] JOB_REPEATEDLY_FAILING", job.id, job.kind, message);
  const { sendAdminAlert } = await import("@/lib/observability.server");
  await sendAdminAlert(`Tejla racuni: posao ${job.id} pada (${job.kind})`, [
    `Posao u redu za FIRA racune ponovljeno pada (${ALERT_AT}. pokusaj).`,
    `Vrsta: ${job.kind}`,
    `Stripe invoice: ${job.stripe_invoice_id}`,
    `Iznos: ${(job.amount_total / 100).toFixed(2)} ${job.currency.toUpperCase()}`,
    `Greska: ${message}`,
    "Red se automatski ponavlja; racun ce biti izdan naknadno cim prodje.",
  ]);
}
