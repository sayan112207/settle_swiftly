import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { extendChat } from "@/lib/services/legal-api.server";

/** `POST /api/v1/advocate/matters/{id}/extend-chat` — keeps the chat 30 days longer. */
export const Route = createFileRoute("/api/v1/advocate/matters/$matterId/extend-chat")({
  server: {
    handlers: {
      POST: ({ params }) =>
        handleApi(
          { code: "extend_failed", message: "Couldn't extend this chat. Please try again." },
          async () => json(await extendChat(params.matterId)),
        ),
    },
  },
});
