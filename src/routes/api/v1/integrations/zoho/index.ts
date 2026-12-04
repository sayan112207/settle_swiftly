import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { disconnectZoho, getZohoStatus } from "@/lib/services/zoho.server";

/**
 * `GET /api/v1/integrations/zoho` — the org's Zoho Books connection, payments
 * waiting for approval, and recent sync runs. `DELETE` — disconnect: the
 * refresh token is revoked at Zoho and wiped here. Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "zoho_unavailable", message: "Couldn't load the Zoho Books connection." },
          async () => json(await getZohoStatus(await resolveCaller())),
        ),
      DELETE: () =>
        handleApi(
          {
            code: "disconnect_failed",
            message: "Couldn't disconnect Zoho Books. Please try again.",
          },
          async () => {
            await disconnectZoho(await resolveCaller());
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
