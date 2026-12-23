import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { buildMatterList, createMatters } from "@/lib/services/legal-api.server";

/** `GET` the business's matters, or `POST` a selection to an advocate (one matter per account). */
export const Route = createFileRoute("/api/v1/legal/matters/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load matters. Please try again." },
          async () => json(await buildMatterList("business")),
        ),
      POST: ({ request }) =>
        handleApi(
          {
            code: "create_failed",
            message: "Couldn't send this to the advocate. Please try again.",
          },
          async () => json(await createMatters(await readJsonBody(request))),
        ),
    },
  },
});
