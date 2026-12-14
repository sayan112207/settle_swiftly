import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { queueReceipt } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/integrations/tally/writes` — post a payment recorded here into
 * Tally as a receipt: `{payment_id, deposit_ledger}`. It waits for an owner or
 * admin to approve it, then goes out on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/tally/writes/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          { code: "queue_failed", message: "Couldn't queue that for Tally. Please try again." },
          async () =>
            json(await queueReceipt(await resolveCaller(), await readJsonBody(request)), 201),
        ),
    },
  },
});
