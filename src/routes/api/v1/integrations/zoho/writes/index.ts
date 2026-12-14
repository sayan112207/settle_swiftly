import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { queuePayment } from "@/lib/services/zoho.server";

/**
 * `POST /api/v1/integrations/zoho/writes` — post a payment recorded here into
 * Zoho Books: `{payment_id, payment_mode}`. It waits for an owner or admin to
 * approve it, then goes out on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/writes/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          {
            code: "queue_failed",
            message: "Couldn't queue that for Zoho Books. Please try again.",
          },
          async () =>
            json(await queuePayment(await resolveCaller(), await readJsonBody(request)), 201),
        ),
    },
  },
});
