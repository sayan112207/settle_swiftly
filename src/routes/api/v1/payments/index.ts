import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { addPaymentSchema, parseBody, recordPayment } from "@/lib/services/payment-queue.server";

/** `POST /api/v1/payments/` — money typed in from a bank statement. */
export const Route = createFileRoute("/api/v1/payments/")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          { code: "add_failed", message: "Couldn't add that payment. Please try again." },
          async () => {
            const caller = await resolveCaller();
            const input = parseBody(addPaymentSchema, await readJsonBody(request));
            return json(await recordPayment(caller, input), 201);
          },
        ),
    },
  },
});
