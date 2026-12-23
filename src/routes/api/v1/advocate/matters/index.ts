import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildMatterList } from "@/lib/services/legal-api.server";

/** `GET /api/v1/advocate/matters` — matters assigned to the signed-in advocate. */
export const Route = createFileRoute("/api/v1/advocate/matters/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load your matters. Please try again." },
          async () => json(await buildMatterList("advocate")),
        ),
    },
  },
});
