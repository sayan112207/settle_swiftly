import { createFileRoute } from "@tanstack/react-router";

import { handleApi, readJsonBody } from "@/lib/services/api.server";
import { requireGatewaySecret } from "@/lib/services/internal-auth.server";
import { recordConnectorStatus } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/internal/tally/status` — the gateway relays the connector's
 * hello and status frames, and marks it seen.
 */
export const Route = createFileRoute("/api/v1/internal/tally/status")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "status_failed", message: "Couldn't record the status." }, async () => {
          await requireGatewaySecret(request);
          await recordConnectorStatus(await readJsonBody(request));
          return new Response(null, { status: 204 });
        }),
    },
  },
});
