import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { applyEvent, applySchema, eventId, parseBody } from "@/lib/services/payment-queue.server";

/** `POST /api/v1/payments/$eventId/apply` — apply a credit to invoices. */
export const Route = createFileRoute("/api/v1/payments/$eventId/apply")({
  server: {
    handlers: {
      POST: ({ params, request }) =>
        handleApi(
          { code: "apply_failed", message: "Couldn't apply that payment. Please try again." },
          async () => {
            const caller = await resolveCaller();
            const input = parseBody(applySchema, await readJsonBody(request));
            return json(await applyEvent(caller, eventId(params.eventId), input));
          },
        ),
    },
  },
});
