import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";
import { syncAllConnections } from "@/lib/services/zoho.server";

/**
 * `POST /api/v1/internal/zoho/sync` — one sync pass for every connected org.
 * Called by the `zoho-sync` cron job every 15 minutes. Safe to repeat: each
 * batch carries its own cursor, and a lease stops passes overlapping.
 */
export const Route = createFileRoute("/api/v1/internal/zoho/sync")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "sync_failed", message: "The Zoho Books sync failed." }, async () => {
          await requireCronSecret(request);
          return json({ outcomes: await syncAllConnections() });
        }),
    },
  },
});
