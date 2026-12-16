import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { listPaymentMethods } from "@/lib/services/quickbooks.server";

/**
 * `GET /api/v1/integrations/quickbooks/payment-methods` — the company's active
 * payment methods (Cash, Check and its own), for posting a payment.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/payment-methods")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          {
            code: "methods_unavailable",
            message: "Couldn't load payment methods from QuickBooks.",
          },
          async () => json({ methods: await listPaymentMethods(await resolveCaller()) }),
        ),
    },
  },
});
