import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { buildNotes, createNote } from "@/lib/services/notes.server";

/** `GET` and `POST /api/v1/notes`. */
export const Route = createFileRoute("/api/v1/notes/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load your notes. Please try again." },
          async () => json(await buildNotes()),
        ),
      POST: ({ request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't save that note. Please try again." },
          async () => json(await createNote(await readJsonBody(request))),
        ),
    },
  },
});
