import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { requireGatewaySecret } from "@/lib/services/internal-auth.server";
import { authenticateDevice } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/internal/tally/authenticate` — the gateway asks which
 * connection a device token belongs to before it accepts the socket.
 */
export const Route = createFileRoute("/api/v1/internal/tally/authenticate")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "auth_failed", message: "Couldn't check the connector." }, async () => {
          await requireGatewaySecret(request);
          return json(await authenticateDevice(await readJsonBody(request)));
        }),
    },
  },
});
