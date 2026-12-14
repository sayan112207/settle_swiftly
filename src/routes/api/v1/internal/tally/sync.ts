import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";
import { syncAllConnections } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/internal/tally/sync` — one sync pass for every connected org.
 * Called by the `tally-sync` cron job every 15 minutes. Safe to repeat: a pass
 * that is cut off leaves its cursors where they were.
 */
export const Route = createFileRoute("/api/v1/internal/tally/sync")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "sync_failed", message: "The Tally sync failed." }, async () => {
          await requireCronSecret(request);
          return json({ outcomes: await syncAllConnections() });
        }),
    },
  },
});
