import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { createPairingCode } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/integrations/tally/pairing-codes` — a code to type into the
 * connector, valid for 10 minutes and once. Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/tally/pairing-codes")({
  server: {
    handlers: {
      POST: () =>
        handleApi(
          { code: "pairing_failed", message: "Couldn't create a code. Please try again." },
          async () => json(await createPairingCode(await resolveCaller()), 201),
        ),
    },
  },
});
