import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { runDiscounts } from "@/lib/services/discounts.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";

/** `POST /api/v1/internal/discounts/run` — the `early-discounts` cron job. */
export const Route = createFileRoute("/api/v1/internal/discounts/run")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "discounts_failed", message: "The discount run failed." }, async () => {
          await requireCronSecret(request);
          const result = await runDiscounts();
          return json(result, result.errors.length > 0 ? 500 : 200);
        }),
    },
  },
});
