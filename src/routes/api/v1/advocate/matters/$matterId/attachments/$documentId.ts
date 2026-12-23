import { createFileRoute } from "@tanstack/react-router";

import { handleApi } from "@/lib/services/api.server";
import { downloadAttachment } from "@/lib/services/legal-api.server";

/** `GET /api/v1/advocate/matters/{id}/attachments/{document}` — the decrypted file, as a download. */
export const Route = createFileRoute("/api/v1/advocate/matters/$matterId/attachments/$documentId")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "download_failed", message: "Couldn't download that file. Please try again." },
          () => downloadAttachment("advocate", params.matterId, params.documentId),
        ),
    },
  },
});
