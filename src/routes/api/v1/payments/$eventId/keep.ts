import { createFileRoute } from "@tanstack/react-router";

import { handleApi, resolveCaller } from "@/lib/services/api.server";
import { eventId, keepOnAccount } from "@/lib/services/payment-queue.server";

/** `POST /api/v1/payments/$eventId/keep` — keep the money on the client's account. */
export const Route = createFileRoute("/api/v1/payments/$eventId/keep")({
  server: {
    handlers: {
      POST: ({ params }) =>
        handleApi(
          { code: "keep_failed", message: "Couldn't keep that on account. Please try again." },
          async () => {
            await keepOnAccount(await resolveCaller(), eventId(params.eventId));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
