import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { uploadAttachment } from "@/lib/services/legal-api.server";

/** `POST /api/v1/advocate/matters/{id}/attachments` (multipart `file`) — stages a file for the next message. */
export const Route = createFileRoute("/api/v1/advocate/matters/$matterId/attachments/")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        handleApi(
          { code: "upload_failed", message: "Couldn't upload that file. Please try again." },
          async () => json(await uploadAttachment("advocate", params.matterId, request)),
        ),
    },
  },
});
