import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { queuePayment } from "@/lib/services/quickbooks.server";

/**
 * `POST /api/v1/integrations/quickbooks/writes` — post a payment recorded here
 * into QuickBooks: `{payment_id, payment_method_id}`, the method being an id
 * from `/payment-methods` or null. It waits for an owner or admin to approve
 * it, then goes out on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/writes/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          {
            code: "queue_failed",
            message: "Couldn't queue that for QuickBooks. Please try again.",
          },
          async () =>
            json(await queuePayment(await resolveCaller(), await readJsonBody(request)), 201),
        ),
    },
  },
});
