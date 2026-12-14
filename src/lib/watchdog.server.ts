import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  processInactiveAccounts,
  type InactiveAccountsResult,
} from "./inactive-accounts.server";
import {
  processExpiredInvitationNotices,
  type InvitationNoticesResult,
} from "./invitation-expiry.server";
import { sendAdminAlert } from "./observability.server";

/**
 * Watchdog (Faza 2, S7): provjerava svjezinu heartbeat zapisa cronova i
 * sumira serverske greske. Zove ga pg_cron svaki sat (brze uzbune) i
 * NEOVISNI Vercel cron s landinga jednom dnevno s digest=true (ako pg_cron
 * umre, s njim staju i hookovi i njihova satna provjera - vanjski ga
 * nadzornik zato mora drzati na oku).
 */

type StaleRule = { name: string; maxAgeMin: number; enabled: () => boolean };

const STALE_RULES: StaleRule[] = [
  /* send-reminders ide svake minute; 15 min bez uspjeha = problem */
  { name: "send-reminders", maxAgeMin: 15, enabled: () => true },
  /* tejla-messages ide svaki sat (i izvan prozora upisuje otkucaj) */
  { name: "tejla-messages", maxAgeMin: 90, enabled: () => true },
  /* invoice-jobs ide svakih 5 min, bitan tek kad je FIRA ukljucena */
  { name: "invoice-jobs", maxAgeMin: 30, enabled: () => process.env["FIRA_ENABLED"] === "true" },
];

const ERROR_WINDOW_MS = 24 * 60 * 60 * 1000;
const ERROR_RETENTION_DAYS = 30;
/* Zapisi dostave (podsjetnici + Tejline poruke) cuvaju se 90 dana
   (ZAVRSNA PROVJERA, 7.12.2026.; rok predlozen Mateji). */
const DELIVERY_RETENTION_DAYS = 90;
/* Neiskoristene i opozvane pozivnice brisu se 90 dana nakon isteka odnosno
   opoziva (Matejina potvrda, 11.12.2026.): e-adresa pozvane osobe tada
   nestaje iz baze. */
const INVITATION_PURGE_DAYS_AFTER_EXPIRY = 90;

export type WatchdogResult = {
  ok: boolean;
  stale: { name: string; lastOkAt: string | null }[];
  errors24h: Record<string, number>;
  alerted: boolean;
  inactiveAccounts?: InactiveAccountsResult | undefined;
  invitationNotices?: InvitationNoticesResult | undefined;
};

export async function runWatchdog(options: { digest?: boolean } = {}): Promise<WatchdogResult> {
  const now = Date.now();

  const { data: beats, error: beatsError } = await supabaseAdmin
    .from("cron_heartbeats")
    .select("name, last_ok_at");
  if (beatsError) console.error("[watchdog] HEARTBEATS_READ_FAILED", beatsError.code);
  const byName = new Map((beats ?? []).map((b) => [b.name as string, b.last_ok_at as string]));

  const stale: WatchdogResult["stale"] = [];
  for (const rule of STALE_RULES) {
    if (!rule.enabled()) continue;
    const lastOkAt = byName.get(rule.name) ?? null;
    const fresh = lastOkAt !== null && now - Date.parse(lastOkAt) < rule.maxAgeMin * 60_000;
    if (!fresh) stale.push({ name: rule.name, lastOkAt });
  }

  /* Greske zadnja 24 h, grupirane po scopeu (limit je dovoljan za pregled). */
  const windowStart = new Date(now - ERROR_WINDOW_MS).toISOString();
  const { data: errorRows } = await supabaseAdmin
    .from("app_errors")
    .select("scope")
    .gte("created_at", windowStart)
    .limit(500);
  const errors24h: Record<string, number> = {};
  for (const row of errorRows ?? []) {
    const scope = row.scope as string;
    errors24h[scope] = (errors24h[scope] ?? 0) + 1;
  }

  /* Retencija: greske starije od 30 dana se brisu. */
  const retentionEdge = new Date(now - ERROR_RETENTION_DAYS * 86_400_000).toISOString();
  await supabaseAdmin.from("app_errors").delete().lt("created_at", retentionEdge);

  /* Retencija zapisa dostave: prvo dostave, pa zapisi obavijesti (sadrze
     naslov/tekst poruke), oboje starije od 90 dana. */
  const deliveryEdge = new Date(now - DELIVERY_RETENTION_DAYS * 86_400_000).toISOString();
  await supabaseAdmin.from("notification_deliveries").delete().lt("created_at", deliveryEdge);
  await supabaseAdmin.from("notification_events").delete().lt("created_at", deliveryEdge);

  /* Ciscenje pozivnica: neiskoristene 90 dana nakon isteka, opozvane 90
     dana nakon opoziva (cancelled_at postavlja DB trigger; backfill u
     migraciji pokriva starije redove). Prihvacene ostaju kao evidencija
     nastanka clanstva. */
  const invitationEdge = new Date(
    now - INVITATION_PURGE_DAYS_AFTER_EXPIRY * 86_400_000,
  ).toISOString();
  await supabaseAdmin
    .from("family_invitations")
    .delete()
    .eq("status", "pending")
    .lt("expires_at", invitationEdge);
  await supabaseAdmin
    .from("family_invitations")
    .delete()
    .eq("status", "cancelled")
    .lt("cancelled_at", invitationEdge);

  let alerted = false;
  const staleLines = stale.map(
    (s) => `  ${s.name}: zadnji uspjeh ${s.lastOkAt ?? "NIKAD (nema otkucaja)"}`,
  );
  const errorLines = Object.entries(errors24h)
    .sort((a, b) => b[1] - a[1])
    .map(([scope, count]) => `  ${scope}: ${count}`);

  if (stale.length > 0) {
    alerted = await sendAdminAlert("Tejla nadzor: cron ne radi", [
      "Sljedecim cron poslovima nedostaje svjez uspjesan krug:",
      ...staleLines,
      "",
      "Provjeriti pg_cron (cron.job_run_details, net._http_response) i Vercel logove.",
    ]);
  }

  /* Neaktivni racuni i obavijesti o isteklim pozivnicama obradjuju se
     jednom dnevno, uz digest krug (vanjski Vercel cron s landinga); satni
     krugovi ih preskacu. */
  let inactiveAccounts: InactiveAccountsResult | undefined;
  let invitationNotices: InvitationNoticesResult | undefined;
  if (options.digest) {
    inactiveAccounts = await processInactiveAccounts();
    invitationNotices = await processExpiredInvitationNotices();

    const inactiveLines =
      inactiveAccounts.candidates > 0 ||
      inactiveAccounts.warned > 0 ||
      inactiveAccounts.deleted > 0 ||
      inactiveAccounts.skipped > 0
        ? [
            `  kandidata: ${inactiveAccounts.candidates}, upozoreno: ${inactiveAccounts.warned}, izbrisano: ${inactiveAccounts.deleted}, preskoceno: ${inactiveAccounts.skipped}`,
          ]
        : ["  nema"];

    const digestSent = await sendAdminAlert("Tejla nadzor: dnevni pregled", [
      `Stanje: ${stale.length === 0 ? "sve uredno" : `${stale.length} cron problema`}`,
      "",
      "Cronovi bez svjezeg uspjeha:",
      ...(staleLines.length ? staleLines : ["  nema"]),
      "",
      "Serverske greske zadnja 24 h:",
      ...(errorLines.length ? errorLines : ["  nema"]),
      "",
      "Neaktivni racuni (12 mj pravilo):",
      ...inactiveLines,
      "",
      `Obavijesti o isteklim pozivnicama: ${invitationNotices.notified}`,
    ]);
    alerted = alerted || digestSent;
  }

  return { ok: stale.length === 0, stale, errors24h, alerted, inactiveAccounts, invitationNotices };
}
