import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildPayerGrades } from "@/lib/services/payer-grades.server";

/** `GET /api/v1/payer-grades` — settings and every account's grade inputs. */
export const Route = createFileRoute("/api/v1/payer-grades/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "grades_unavailable", message: "Couldn't load payer grades." },
          async () => {
            return json(await buildPayerGrades());
          },
        ),
    },
  },
});
