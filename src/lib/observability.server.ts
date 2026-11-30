import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";

/**
 * Observability (Faza 2, nalaz S7): heartbeat cronova, log serverskih
 * gresaka i mail upozorenja administratorima. Sve je best-effort i
 * fail-open: kvar nadzora nikad ne smije srusiti posao koji nadzire.
 *
 * PRAVILO PRIVATNOSTI: u app_errors NIKAD ne idu osobni podaci (mailovi,
 * imena, sadrzaj unosa) - samo scope, tehnicka poruka i statusni kod.
 */

/** Upis otkucaja NAKON uspjesnog kruga crona; izostanak otkucaja = uzbuna. */
export async function heartbeat(name: string, result?: Record<string, unknown>): Promise<void> {
  try {
    await supabaseAdmin.from("cron_heartbeats").upsert(
      {
        name,
        last_ok_at: new Date().toISOString(),
        last_result: (result ?? null) as Json,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "name" },
    );
  } catch (err) {
    console.error("[observability] HEARTBEAT_FAILED", name, (err as Error).message);
  }
}

/** Serverska greska u log + bazu (za watchdog pregled). Bez osobnih podataka! */
export async function reportServerError(
  scope: string,
  message: string,
  status?: number,
): Promise<void> {
  console.error(`[${scope}]`, status ?? "", message);
  try {
    await supabaseAdmin.from("app_errors").insert({
      scope,
      message: message.slice(0, 500),
      status: status ?? null,
    });
  } catch (err) {
    console.error("[observability] ERROR_STORE_FAILED", scope, (err as Error).message);
  }
}

/**
 * Mail administratorima kroz Resend. Adresa: ALERT_EMAIL (fallback
 * BILLING_ALERT_EMAIL). Bez konfiguracije vraca false i samo loga.
 */
export async function sendAdminAlert(subject: string, lines: string[]): Promise<boolean> {
  const apiKey = process.env["RESEND_API_KEY"];
  const to = process.env["ALERT_EMAIL"] ?? process.env["BILLING_ALERT_EMAIL"];
  if (!apiKey || !to) {
    console.error("[observability] ALERT_NOT_CONFIGURED", subject);
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [to],
        subject,
        text: lines.join("\n"),
      }),
    });
    if (!res.ok) {
      console.error("[observability] ALERT_SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[observability] ALERT_SEND_FAILED", (err as Error).message);
    return false;
  }
}
