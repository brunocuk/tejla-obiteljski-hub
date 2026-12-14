/**
 * Potvrda brisanja racuna na zahtjev korisnika (Matejin predlozak br. 22,
 * konacni tekstovi 14.12.2026.). Salje se NAKON dovrsenog brisanja, na
 * adresu zabiljezenu prije brisanja auth racuna. Best-effort: pad slanja
 * ne smije ponistiti vec provedeno brisanje, pa pozivatelj gresku samo
 * biljezi.
 */
export async function sendAccountDeletionConfirmation(email: string): Promise<boolean> {
  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey || !email.includes("@")) return false;

  const datum = new Intl.DateTimeFormat("hr-HR", {
    dateStyle: "medium",
    timeZone: "Europe/Zagreb",
  }).format(new Date());

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env["AUTH_EMAIL_FROM"] ?? "Tejla <noreply@tejla.app>",
        to: [email],
        reply_to: "tejla@tejla.app",
        subject: "Tvoj račun u Tejli je izbrisan",
        text: [
          "Bok!",
          "",
          `Brisanje tvojeg računa u Tejli dovršeno je ${datum}`,
          "",
          "Hvala ti na povjerenju. Ako imaš pitanje o brisanju ili nam želiš ispričati kako ti je bilo koristiti Tejlu, možeš nam pisati na tejla@tejla.app.",
          "",
          "Lijep pozdrav,",
          "Tejla",
        ].join("\n"),
      }),
    });
    if (!res.ok) {
      console.error("DELETION_CONFIRM_SEND_FAILED", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("DELETION_CONFIRM_SEND_FAILED", (err as Error).message);
    return false;
  }
}
