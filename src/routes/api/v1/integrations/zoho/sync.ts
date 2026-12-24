import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { syncNow } from "@/lib/services/zoho.server";

/** `POST /api/v1/integrations/zoho/sync` — "Sync now". Owners and admins only. */
export const Route = createFileRoute("/api/v1/integrations/zoho/sync")({
  server: {
    handlers: {
      POST: () =>
        handleApi(
          { code: "sync_failed", message: "Couldn't sync Zoho Books. Please try again." },
          async () => json(await syncNow(await resolveCaller())),
        ),
    },
  },
});
