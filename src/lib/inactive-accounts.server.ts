import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { reportServerError } from "./observability.server";

/**
 * Neaktivni racuni (Matejina odluka, 11.12.2026.): racun bez aktivnog
 * pristupa obiteljskom prostoru brise se nakon 12 mjeseci bez prijave,
 * uz e-mail upozorenje 30 dana unaprijed.
 *
 * Tok (poziva ga watchdog jednom dnevno, uz digest krug):
 *   1. kandidati iz inactive_account_candidates() (12 mj bez aktivnosti,
 *      nijedan njihov prostor nema family_has_access)
 *   2. kandidat bez zapisa upozorenja -> mail pa zapis u
 *      inactive_account_notices s delete_after = +30 dana (mail prvo:
 *      pad izmedju maila i upisa znaci u najgorem slucaju dupli mail,
 *      nikad brisanje bez maila)
 *   3. zapis s isteklim delete_after: ako korisnik VISE NIJE kandidat
 *      (prijavio se ili prostor opet ima pristup) zapis se brise; inace
 *      purge_account_data (auto prijenos vlasnistva prostora) + brisanje
 *      auth racuna
 *
 * INACTIVE_ACCOUNT_MONTHS env mijenja prag bez deploya; 0 iskljucuje sve.
 */

const WARNING_DAYS = 30;

export function inactiveMonths(): number {
  const raw = process.env["INACTIVE_ACCOUNT_MONTHS"];
  if (raw === undefined || raw === "") return 12;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 12;
}

type Candidate = { user_id: string; email: string; last_activity: string };

/* Kopija: Matejin predlozak br. 21 (konacni tekstovi, 14.12.2026.). */
function warningEmail(email: string, deleteAfterIso: string): { subject: string; text: string } {
  const hr = new Intl.DateTimeFormat("hr-HR", {
    dateStyle: "medium",
    timeZone: "Europe/Zagreb",
  }).format(new Date(deleteAfterIso));
  return {
    subject: "Želiš li zadržati svoj račun u Tejli?",
    text: [
      "Bok!",
      "",
      `Prošlo je 12 mjeseci od tvoje zadnje prijave u Tejlu, a trenutačno nemaš aktivan pristup obiteljskom prostoru. Tvoj je račun predviđen za brisanje ${hr}`,
      "",
      "Ako ga želiš zadržati, dovoljno je da se do tog datuma prijaviš u Tejlu.",
      "",
      "Prijavi se u Tejlu: https://app.tejla.app",
      "",
      "Ako se ne možeš prijaviti ili ti treba pomoć, piši nam na tejla@tejla.app.",
      "",
      "Lijep pozdrav,",
      "Tejla",
    ].join("\n"),
  };
}

async function sendWarningEmail(email: string, deleteAfterIso: string): Promise<boolean> {
  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey) {
    console.error("[inactive-accounts] RESEND_NOT_CONFIGURED");
    return false;
  }
  const { subject, text } = warningEmail(email, deleteAfterIso);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [email],
        subject,
        text,
      }),
    });
    if (!res.ok) {
      await reportServerError("inactive-accounts", "WARNING_SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    await reportServerError("inactive-accounts", `WARNING_SEND_FAILED ${(err as Error).message}`);
    return false;
  }
}

export type InactiveAccountsResult = {
  candidates: number;
  warned: number;
  deleted: number;
  cleared: number;
  skipped: number;
};

export async function processInactiveAccounts(): Promise<InactiveAccountsResult> {
  const result: InactiveAccountsResult = {
    candidates: 0,
    warned: 0,
    deleted: 0,
    cleared: 0,
    skipped: 0,
  };
  const months = inactiveMonths();
  if (months === 0) return result;

  const { data: candidateRows, error: candidatesError } = await supabaseAdmin.rpc(
    "inactive_account_candidates",
    { _inactive_months: months },
  );
  if (candidatesError) {
    await reportServerError("inactive-accounts", `CANDIDATES_FAILED ${candidatesError.code}`);
    return result;
  }
  const candidates = (candidateRows ?? []) as Candidate[];
  result.candidates = candidates.length;
  const candidateIds = new Set(candidates.map((c) => c.user_id));

  const { data: noticeRows, error: noticesError } = await supabaseAdmin
    .from("inactive_account_notices")
    .select("user_id, email, delete_after");
  if (noticesError) {
    await reportServerError("inactive-accounts", `NOTICES_READ_FAILED ${noticesError.code}`);
    return result;
  }
  const notices = noticeRows ?? [];
  const noticedIds = new Set(notices.map((n) => n.user_id as string));

  /* 2. Novi kandidati dobivaju upozorenje. */
  for (const candidate of candidates) {
    if (noticedIds.has(candidate.user_id)) continue;
    const deleteAfter = new Date(Date.now() + WARNING_DAYS * 86_400_000).toISOString();
    const sent = await sendWarningEmail(candidate.email, deleteAfter);
    if (!sent) continue;
    const { error: insertError } = await supabaseAdmin.from("inactive_account_notices").insert({
      user_id: candidate.user_id,
      email: candidate.email,
      delete_after: deleteAfter,
    });
    if (insertError) {
      await reportServerError("inactive-accounts", `NOTICE_INSERT_FAILED ${insertError.code}`);
      continue;
    }
    result.warned += 1;
  }

  /* 3. Istekli rokovi: brisanje ili otpust upozorenja. */
  const nowIso = new Date().toISOString();
  for (const notice of notices) {
    const userId = notice.user_id as string;
    if (!candidateIds.has(userId)) {
      /* Korisnik se u medjuvremenu prijavio ili opet ima pristup. */
      await supabaseAdmin.from("inactive_account_notices").delete().eq("user_id", userId);
      result.cleared += 1;
      continue;
    }
    if ((notice.delete_after as string) > nowIso) continue;

    const { error: purgeError } = await supabaseAdmin.rpc("purge_account_data", {
      _uid: userId,
      _auto_transfer: true,
    });
    if (purgeError) {
      /* Npr. vlasnik prostora bez druge odrasle osobe: preskoci i javi. */
      await reportServerError("inactive-accounts", `PURGE_FAILED ${purgeError.code}`);
      result.skipped += 1;
      continue;
    }
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (authError && !/not\s*found/i.test(authError.message)) {
      await reportServerError("inactive-accounts", "AUTH_DELETE_FAILED");
      result.skipped += 1;
      continue;
    }
    await supabaseAdmin
      .from("account_deletion_requests")
      .update({ status: "completed", completed_at: new Date().toISOString(), user_id: null })
      .eq("user_id", userId);
    /* Zapis upozorenja nestaje kaskadom s auth racunom. */
    result.deleted += 1;
  }

  return result;
}
