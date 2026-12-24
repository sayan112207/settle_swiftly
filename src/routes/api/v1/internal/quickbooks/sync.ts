import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";
import { syncAllConnections } from "@/lib/services/quickbooks.server";

/**
 * `POST /api/v1/internal/quickbooks/sync` — one sync pass for every connected org.
 * Called by the `quickbooks-sync` cron job every 15 minutes. Safe to repeat: each
 * batch carries its own cursor, and a lease stops passes overlapping.
 */
export const Route = createFileRoute("/api/v1/internal/quickbooks/sync")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "sync_failed", message: "The QuickBooks sync failed." }, async () => {
          await requireCronSecret(request);
          return json({ outcomes: await syncAllConnections() });
        }),
    },
  },
});
