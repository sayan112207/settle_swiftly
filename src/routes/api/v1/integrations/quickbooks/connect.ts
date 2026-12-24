import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { startConnect } from "@/lib/services/quickbooks.server";

/**
 * `POST /api/v1/integrations/quickbooks/connect` — returns `{authorize_url}`, Intuit's
 * consent page. The browser goes there; Intuit sends it back to `/callback`.
 * Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/connect")({
  server: {
    handlers: {
      POST: () =>
        handleApi(
          {
            code: "connect_failed",
            message: "Couldn't start connecting QuickBooks. Please try again.",
          },
          async () => json(await startConnect(await resolveCaller())),
        ),
    },
  },
});
