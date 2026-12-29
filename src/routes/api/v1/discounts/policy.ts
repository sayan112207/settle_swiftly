import { createFileRoute } from "@tanstack/react-router";

import { handleApi, readJsonBody } from "@/lib/services/api.server";
import { savePolicy } from "@/lib/services/discounts.server";

/** `PUT /api/v1/discounts/policy` — owners and admins. */
export const Route = createFileRoute("/api/v1/discounts/policy")({
  server: {
    handlers: {
      PUT: ({ request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't save that change. Please try again." },
          async () => {
            await savePolicy(await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
