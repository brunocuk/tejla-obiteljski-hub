import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Obavijest posiljatelju kad obiteljska pozivnica istekne neprihvacena
 * (Matejin predlozak br. 6, konacni tekstovi 14.12.2026.). Poziva je
 * watchdog u dnevnom digest krugu.
 *
 * Tocno jednom: claim u lifecycle_emails s kind "invite-expired:<id>"
 * (kind je slobodan tekst bas za ovakve cikluse). LOOKBACK ogranicava na
 * svjeze istekle pozivnice, pa prvi deploy ne maila povijesne.
 */

const LOOKBACK_DAYS = 7;
const SEND_PAUSE_MS = 600;

export type InvitationNoticesResult = { notified: number };

type ExpiredInvitation = {
  id: string;
  family_id: string;
  invited_by: string | null;
  expires_at: string;
};

export async function processExpiredInvitationNotices(): Promise<InvitationNoticesResult> {
  const result: InvitationNoticesResult = { notified: 0 };
  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey) return result;

  const nowIso = new Date().toISOString();
  const lookbackIso = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const { data: rows, error } = await supabaseAdmin
    .from("family_invitations")
    .select("id, family_id, invited_by, expires_at")
    .eq("status", "pending")
    .lt("expires_at", nowIso)
    .gt("expires_at", lookbackIso)
    .limit(50);
  if (error) {
    console.error("[invite-expiry] SELECT_FAILED", error.code);
    return result;
  }

  for (const invitation of (rows ?? []) as ExpiredInvitation[]) {
    if (!invitation.invited_by) continue;

    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(invitation.invited_by);
    const email = userData?.user?.email;
    if (!email) continue;

    const { data: family } = await supabaseAdmin
      .from("families")
      .select("name")
      .eq("id", invitation.family_id)
      .maybeSingle();
    const familyName = family?.name?.trim() ?? "";

    const kind = `invite-expired:${invitation.id}`;
    const { error: claimError } = await supabaseAdmin
      .from("lifecycle_emails")
      .insert({ family_id: invitation.family_id, kind });
    if (claimError) continue; /* 23505: vec poslano u ranijem krugu */

    const sent = await sendExpiryNotice(apiKey, email, familyName);
    if (!sent) {
      await supabaseAdmin
        .from("lifecycle_emails")
        .delete()
        .eq("family_id", invitation.family_id)
        .eq("kind", kind);
      continue;
    }
    result.notified += 1;
    await new Promise((resolve) => setTimeout(resolve, SEND_PAUSE_MS));
  }

  return result;
}

/* Kopija: Matejin predlozak br. 6. */
async function sendExpiryNotice(
  apiKey: string,
  to: string,
  familyName: string,
): Promise<boolean> {
  const prostor = familyName ? `prostor ${familyName}` : "tvoj obiteljski prostor";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [to],
        subject: "Pozivnica za tvoj obiteljski prostor je istekla",
        text: [
          "Bok!",
          "",
          `Pozivnica za ${prostor} istekla je prije nego što je prihvaćena. Ako osoba i dalje želi pristup prostoru, iz Tejle možeš poslati novu pozivnicu.`,
          "",
          "Otvori Tejlu: https://app.tejla.app",
          "",
          "Ako nova pozivnica ne stigne, javi nam se na tejla@tejla.app. Rado ćemo pomoći.",
          "",
          "Lijep pozdrav,",
          "Tejla",
        ].join("\n"),
      }),
    });
    if (!res.ok) {
      console.error("[invite-expiry] SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[invite-expiry] SEND_FAILED", (err as Error).message);
    return false;
  }
}
