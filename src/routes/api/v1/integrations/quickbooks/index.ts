import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { disconnectQuickBooks, getQuickBooksStatus } from "@/lib/services/quickbooks.server";

/**
 * `GET /api/v1/integrations/quickbooks` — the org's QuickBooks connection, payments
 * waiting for approval, and recent sync runs. `DELETE` — disconnect: the
 * tokens are wiped here; revoking the refresh token at Intuit is best effort, so
 * a 204 confirms only the local disconnect. Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "quickbooks_unavailable", message: "Couldn't load the QuickBooks connection." },
          async () => json(await getQuickBooksStatus(await resolveCaller())),
        ),
      DELETE: () =>
        handleApi(
          {
            code: "disconnect_failed",
            message: "Couldn't disconnect QuickBooks. Please try again.",
          },
          async () => {
            await disconnectQuickBooks(await resolveCaller());
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
