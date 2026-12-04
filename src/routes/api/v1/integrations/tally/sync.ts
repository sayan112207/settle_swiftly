import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { syncNow } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/integrations/tally/sync` — "Sync now" in Settings. Runs one
 * pass and answers with what it did. Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/tally/sync")({
  server: {
    handlers: {
      POST: () =>
        handleApi(
          { code: "sync_failed", message: "The sync didn't run. Please try again." },
          async () => json(await syncNow(await resolveCaller())),
        ),
    },
  },
});
