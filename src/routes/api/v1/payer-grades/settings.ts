import { createFileRoute } from "@tanstack/react-router";

import { handleApi, readJsonBody } from "@/lib/services/api.server";
import { saveGradeSettings } from "@/lib/services/payer-grades.server";

/** `PUT /api/v1/payer-grades/settings` — owners and admins. */
export const Route = createFileRoute("/api/v1/payer-grades/settings")({
  server: {
    handlers: {
      PUT: ({ request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't save that change. Please try again." },
          async () => {
            await saveGradeSettings(await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
