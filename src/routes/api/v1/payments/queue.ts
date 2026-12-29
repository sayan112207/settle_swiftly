import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, resolveCaller } from "@/lib/services/api.server";
import { buildPaymentQueue } from "@/lib/services/payment-queue.server";

/** `GET /api/v1/payments/queue` — every credit waiting for a decision. */
export const Route = createFileRoute("/api/v1/payments/queue")({
  server: {
    handlers: {
      GET: () =>
        handleApi({ code: "queue_unavailable", message: "Couldn't load payments." }, async () =>
          json(await buildPaymentQueue(await resolveCaller())),
        ),
    },
  },
});
