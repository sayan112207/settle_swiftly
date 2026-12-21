import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildEligible } from "@/lib/services/legal-api.server";

/** `GET /api/v1/legal/eligible` — invoices that can be escalated, and why others can't. */
export const Route = createFileRoute("/api/v1/legal/eligible")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load eligible invoices. Please try again." },
          async () => json(await buildEligible()),
        ),
    },
  },
});
