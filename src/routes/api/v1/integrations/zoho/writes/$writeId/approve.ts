import { createFileRoute } from "@tanstack/react-router";

import { handleApi, resolveCaller } from "@/lib/services/api.server";
import { approveWrite } from "@/lib/services/zoho.server";

/**
 * `POST /api/v1/integrations/zoho/writes/{id}/approve` — an owner or admin
 * lets a payment go to Zoho Books on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/writes/$writeId/approve")({
  server: {
    handlers: {
      POST: ({ params }) =>
        handleApi(
          { code: "approve_failed", message: "Couldn't approve that. Please try again." },
          async () => {
            await approveWrite(await resolveCaller(), params.writeId);
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
