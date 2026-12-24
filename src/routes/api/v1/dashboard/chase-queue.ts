import { createFileRoute } from "@tanstack/react-router";

import { ApiError, handleApi, json } from "@/lib/services/api.server";
import {
  buildChaseQueue,
  chaseQueueLimitSchema,
  chaseQueueOffsetSchema,
} from "@/lib/services/dashboard-api.server";

/** `GET /api/v1/dashboard/chase-queue?limit=6&offset=0` — ranked chaseable invoices. See docs/api-contract.md §3. */
export const Route = createFileRoute("/api/v1/dashboard/chase-queue")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handleApi(
          { code: "queue_unavailable", message: "Couldn't load the chase queue." },
          async () => {
            const params = new URL(request.url).searchParams;
            const limit = chaseQueueLimitSchema.safeParse(params.get("limit") ?? undefined);
            if (!limit.success) {
              throw new ApiError(422, "invalid_limit", "Show between 1 and 50 invoices.");
            }
            const offset = chaseQueueOffsetSchema.safeParse(params.get("offset") ?? undefined);
            if (!offset.success) {
              throw new ApiError(
                422,
                "invalid_offset",
                "Offset must be a whole number, 0 or more.",
              );
            }
            return json(await buildChaseQueue(limit.data, offset.data));
          },
        ),
    },
  },
});
