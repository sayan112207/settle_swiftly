import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";
import { recalculateGrades } from "@/lib/services/payer-grades.server";

/** `POST /api/v1/internal/grades/recalculate` — the `payer-grades` cron job. */
export const Route = createFileRoute("/api/v1/internal/grades/recalculate")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          { code: "grades_failed", message: "Recalculating payer grades failed." },
          async () => {
            await requireCronSecret(request);
            const result = await recalculateGrades();
            return json(result, result.errors.length > 0 ? 500 : 200);
          },
        ),
    },
  },
});
