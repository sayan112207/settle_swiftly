import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { postMessage } from "@/lib/services/legal-api.server";

/** `POST /api/v1/advocate/matters/{id}/messages` — adds a message, with any staged attachments, to the record. */
export const Route = createFileRoute("/api/v1/advocate/matters/$matterId/messages/")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        handleApi(
          { code: "send_failed", message: "Couldn't send that message. Please try again." },
          async () =>
            json(await postMessage("advocate", params.matterId, await readJsonBody(request))),
        ),
    },
  },
});
