import { createFileRoute } from "@tanstack/react-router";
import { rejectUnauthorizedCron } from "@/lib/cron-auth";

/**
 * Cron hook za obradu reda FIRA racuna (Faza 3) + kvalifikaciju preporuka.
 * Zove ga pg_cron s CRON_SECRET-om (isti model kao send-reminders). Bez
 * FIRA_ENABLED + FIRA_API_KEY je FIRA dio no-op; preporuke idu cim postoji
 * Stripe konfiguracija (neovisno o FIRA-i).
 */
export const Route = createFileRoute("/api/public/hooks/invoice-jobs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rejected = rejectUnauthorizedCron(request);
        if (rejected) return rejected;
        const { processInvoiceJobs } = await import("@/lib/billing/invoice-jobs.server");
        const result = await processInvoiceJobs();
        const { processReferrals } = await import("@/lib/billing/referrals.server");
        const referrals = await processReferrals();
        const { processLifecycleEmails } = await import("@/lib/billing/lifecycle-emails.server");
        const lifecycle = await processLifecycleEmails();
        const { heartbeat } = await import("@/lib/observability.server");
        await heartbeat("invoice-jobs", {
          processed: result.processed,
          issued: result.issued.length,
          failed: result.failed.length,
          referralsCredited: referrals.credited,
          trialWelcomesSent: lifecycle.trialWelcomesSent,
        });
        return Response.json({ ...result, referrals, lifecycle });
      },
    },
  },
});
