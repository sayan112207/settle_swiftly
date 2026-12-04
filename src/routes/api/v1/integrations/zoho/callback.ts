import { createFileRoute } from "@tanstack/react-router";

import { handleApi, resolveCaller } from "@/lib/services/api.server";
import { finishConnect } from "@/lib/services/zoho.server";

/**
 * `GET /api/v1/integrations/zoho/callback` — Zoho's redirect after consent.
 * Finishes the connect and sends the browser back to Settings with the result
 * in the query (`connected`, `choose_organization`, `denied`, `expired`, ...).
 * Must match `ZOHO_REDIRECT_URI` and the Zoho API console exactly.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/callback")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handleApi(
          {
            code: "connect_failed",
            message: "Couldn't finish connecting Zoho Books. Please try again.",
          },
          async () => {
            const location = await finishConnect(await resolveCaller(), new URL(request.url));
            return new Response(null, { status: 303, headers: { location } });
          },
        ),
    },
  },
});
