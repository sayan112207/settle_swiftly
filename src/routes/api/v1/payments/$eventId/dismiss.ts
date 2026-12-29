import { createFileRoute } from "@tanstack/react-router";

import { handleApi, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import {
  dismissEvent,
  dismissSchema,
  eventId,
  parseBody,
} from "@/lib/services/payment-queue.server";

/** `POST /api/v1/payments/$eventId/dismiss` — money that isn't a client payment. */
export const Route = createFileRoute("/api/v1/payments/$eventId/dismiss")({
  server: {
    handlers: {
      POST: ({ params, request }) =>
        handleApi(
          { code: "dismiss_failed", message: "Couldn't dismiss that. Please try again." },
          async () => {
            const caller = await resolveCaller();
            const input = parseBody(dismissSchema, await readJsonBody(request));
            await dismissEvent(caller, eventId(params.eventId), input.reason);
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
