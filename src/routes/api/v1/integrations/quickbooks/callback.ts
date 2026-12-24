import { createFileRoute } from "@tanstack/react-router";

import { ApiError, resolveCaller } from "@/lib/services/api.server";
import { finishConnect, quickBooksSettingsUrl } from "@/lib/services/quickbooks.server";

/** A 303 to `location`. */
function redirectTo(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/**
 * `GET /api/v1/integrations/quickbooks/callback` — Intuit's redirect after consent.
 * Finishes the connect and sends the browser back to Settings with the result
 * in the query (`connected`, `denied`, `expired`, `company_mismatch`, ...).
 * Must match `QUICKBOOKS_REDIRECT_URI` and the Intuit app exactly.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/callback")({
  server: {
    handlers: {
      // A browser lands here, so every outcome is a page, never a JSON error.
      GET: async ({ request }) => {
        try {
          return redirectTo(await finishConnect(await resolveCaller(), new URL(request.url)));
        } catch (failure) {
          // The session ran out during consent: sign in, then connect again.
          if (failure instanceof ApiError && failure.status === 401) return redirectTo("/login");
          console.error("[api] quickbooks connect_failed", failure);
          return redirectTo(quickBooksSettingsUrl("connect_failed"));
        }
      },
    },
  },
});
