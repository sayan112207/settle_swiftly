import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { buildDiscounts } from "@/lib/services/discounts.server";

/** `GET /api/v1/discounts` — the standing offer and every offer made. */
export const Route = createFileRoute("/api/v1/discounts/")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "load_failed", message: "Couldn't load discounts. Please try again." },
          async () => json(await buildDiscounts()),
        ),
    },
  },
});
