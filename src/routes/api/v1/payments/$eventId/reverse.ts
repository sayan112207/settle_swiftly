import { createFileRoute } from "@tanstack/react-router";

import { handleApi, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import {
  eventId,
  parseBody,
  reverseEvent,
  reverseSchema,
} from "@/lib/services/payment-queue.server";

/** `POST /api/v1/payments/$eventId/reverse` — undo an application. */
export const Route = createFileRoute("/api/v1/payments/$eventId/reverse")({
  server: {
    handlers: {
      POST: ({ params, request }) =>
        handleApi(
          { code: "reverse_failed", message: "Couldn't reverse that payment. Please try again." },
          async () => {
            const caller = await resolveCaller();
            const input = parseBody(reverseSchema, await readJsonBody(request));
            await reverseEvent(caller, eventId(params.eventId), input.books_acknowledged);
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
