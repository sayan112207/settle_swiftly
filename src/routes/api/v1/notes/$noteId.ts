import { createFileRoute } from "@tanstack/react-router";

import { requireId } from "@/lib/services/accounts-api.server";
import { handleApi, readJsonBody } from "@/lib/services/api.server";
import { actOnNote } from "@/lib/services/notes.server";

/** `POST /api/v1/notes/{id}`: approve, issue, send, cancel and the rest. */
export const Route = createFileRoute("/api/v1/notes/$noteId")({
  server: {
    handlers: {
      POST: ({ params, request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't do that. Please try again." },
          async () => {
            await actOnNote(requireId(params.noteId), await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
