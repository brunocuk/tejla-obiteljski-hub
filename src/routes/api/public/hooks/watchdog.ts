import { createFileRoute } from "@tanstack/react-router";
import { rejectUnauthorizedCron } from "@/lib/cron-auth";

/**
 * Watchdog hook (Faza 2, S7): satno ga zove pg_cron (bez digesta), a jednom
 * dnevno NEOVISNI Vercel cron s landing projekta s {"digest":true} (dnevni
 * pregled mailom + hvata smrt samog pg_crona).
 */
export const Route = createFileRoute("/api/public/hooks/watchdog")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rejected = rejectUnauthorizedCron(request);
        if (rejected) return rejected;
        let digest = false;
        try {
          const raw = await request.text();
          if (raw) digest = (JSON.parse(raw) as { digest?: boolean }).digest === true;
        } catch {
          /* prazan ili neispravan body = obicna provjera */
        }
        const { runWatchdog } = await import("@/lib/watchdog.server");
        return Response.json(await runWatchdog({ digest }));
      },
    },
  },
});
