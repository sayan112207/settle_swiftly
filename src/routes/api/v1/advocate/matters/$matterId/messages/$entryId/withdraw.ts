import { createFileRoute } from "@tanstack/react-router";

import { handleApi } from "@/lib/services/api.server";
import { withdrawMessage } from "@/lib/services/legal-api.server";

/** `POST /api/v1/advocate/matters/{id}/messages/{entry}/withdraw` — the entry stays as "Message withdrawn". */
export const Route = createFileRoute(
  "/api/v1/advocate/matters/$matterId/messages/$entryId/withdraw",
)({
  server: {
    handlers: {
      POST: ({ params }) =>
        handleApi(
          { code: "withdraw_failed", message: "Couldn't withdraw that message. Please try again." },
          async () => {
            await withdrawMessage("advocate", params.matterId, params.entryId);
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
