import { createFileRoute } from "@tanstack/react-router";
import { rejectUnauthorizedCron } from "@/lib/cron-auth";

/**
 * Cron hook za obradu reda FIRA racuna (Faza 3). Zove ga pg_cron s
 * CRON_SECRET-om (isti model kao send-reminders). Bez FIRA_ENABLED +
 * FIRA_API_KEY obrada je no-op, pa je hook bezopasan i prije ukljucenja.
 */
export const Route = createFileRoute("/api/public/hooks/invoice-jobs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rejected = rejectUnauthorizedCron(request);
        if (rejected) return rejected;
        const { processInvoiceJobs } = await import("@/lib/billing/invoice-jobs.server");
        const result = await processInvoiceJobs();
        return Response.json(result);
      },
    },
  },
});
