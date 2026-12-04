import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { disconnectTally, getTallyStatus } from "@/lib/services/tally.server";

/**
 * `GET /api/v1/integrations/tally` — the org's connector and recent sync runs.
 * `DELETE` — disconnect: the device token stops working at once. Owners and
 * admins only; `tally_disconnect` checks the role.
 */
export const Route = createFileRoute("/api/v1/integrations/tally/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "tally_unavailable", message: "Couldn't load the Tally connection." },
          async () => json(await getTallyStatus(await resolveCaller())),
        ),
      DELETE: () =>
        handleApi(
          { code: "disconnect_failed", message: "Couldn't disconnect Tally. Please try again." },
          async () => {
            await disconnectTally(await resolveCaller());
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
