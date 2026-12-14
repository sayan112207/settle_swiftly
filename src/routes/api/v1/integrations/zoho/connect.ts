import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { startConnect } from "@/lib/services/zoho.server";

/**
 * `POST /api/v1/integrations/zoho/connect` — returns `{authorize_url}`, Zoho's
 * consent page. The browser goes there; Zoho sends it back to `/callback`.
 * Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/connect")({
  server: {
    handlers: {
      POST: () =>
        handleApi(
          {
            code: "connect_failed",
            message: "Couldn't start connecting Zoho Books. Please try again.",
          },
          async () => json(await startConnect(await resolveCaller())),
        ),
    },
  },
});
