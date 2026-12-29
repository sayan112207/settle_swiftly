import { createFileRoute } from "@tanstack/react-router";

import { requireId } from "@/lib/services/accounts-api.server";
import { handleApi, readJsonBody } from "@/lib/services/api.server";
import { setGradeOverride } from "@/lib/services/payer-grades.server";

/** `PUT /api/v1/accounts/{id}/grade-override` — owners and admins; `null` removes it. */
export const Route = createFileRoute("/api/v1/accounts/$accountId/grade-override")({
  server: {
    handlers: {
      PUT: ({ request, params }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't save that change. Please try again." },
          async () => {
            const id = requireId(params.accountId);
            await setGradeOverride(id, await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
