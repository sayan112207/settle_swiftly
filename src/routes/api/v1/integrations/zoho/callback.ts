import { createFileRoute } from "@tanstack/react-router";

import { ApiError, resolveCaller } from "@/lib/services/api.server";
import { finishConnect, zohoSettingsUrl } from "@/lib/services/zoho.server";

/** A 303 to `location`. */
function redirectTo(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/**
 * `GET /api/v1/integrations/zoho/callback` — Zoho's redirect after consent.
 * Finishes the connect and sends the browser back to Settings with the result
 * in the query (`connected`, `choose_organization`, `denied`, `expired`, ...).
 * Must match `ZOHO_REDIRECT_URI` and the Zoho API console exactly.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/callback")({
  server: {
    handlers: {
      // A browser lands here, so every outcome is a page, never a JSON error.
      GET: async ({ request }) => {
        try {
          return redirectTo(await finishConnect(await resolveCaller(), new URL(request.url)));
        } catch (failure) {
          // The session ran out during consent: sign in, then connect again.
          if (failure instanceof ApiError && failure.status === 401) return redirectTo("/login");
          console.error("[api] zoho connect_failed", failure);
          return redirectTo(zohoSettingsUrl("connect_failed"));
        }
      },
    },
  },
});
