import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildMatterDetail } from "@/lib/services/legal-api.server";

/** `GET /api/v1/legal/matters/{id}` — one matter, as the business sees it. */
export const Route = createFileRoute("/api/v1/legal/matters/$matterId/")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "load_failed", message: "Couldn't load this matter. Please try again." },
          async () => json(await buildMatterDetail("business", params.matterId)),
        ),
    },
  },
});
