import { createFileRoute } from "@tanstack/react-router";

/** Jednostrani mrezni raskid pretplate s potvrdom primitka (samo vlasnik). */
export const Route = createFileRoute("/api/billing/cancel")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleCancelRequest } = await import("@/lib/billing/cancel.server");
        return handleCancelRequest(request);
      },
    },
  },
});
