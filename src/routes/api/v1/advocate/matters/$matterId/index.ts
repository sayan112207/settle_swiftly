import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { buildMatterDetail, updateMatter } from "@/lib/services/legal-api.server";

/**
 * `GET /api/v1/advocate/matters/{id}` — one matter with the brief; opening it marks it read.
 * `PATCH` — move the stage or set the next deadline. Each change is an event in the record.
 */
export const Route = createFileRoute("/api/v1/advocate/matters/$matterId/")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "load_failed", message: "Couldn't load this matter. Please try again." },
          async () => json(await buildMatterDetail("advocate", params.matterId)),
        ),
      PATCH: ({ request, params }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't update this matter. Please try again." },
          async () => {
            await updateMatter(params.matterId, await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
