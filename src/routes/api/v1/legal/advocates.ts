import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildAdvocates } from "@/lib/services/legal-api.server";

/** `GET /api/v1/legal/advocates` — the active advocates, read live from the database. */
export const Route = createFileRoute("/api/v1/legal/advocates")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load advocates. Please try again." },
          async () => json(await buildAdvocates()),
        ),
    },
  },
});
