import { createFileRoute } from "@tanstack/react-router";

import {
  listPaymentWrites,
  listPendingWrites,
  paymentIdsParam,
} from "@/lib/services/pending-writes.server";
import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { queuePayment } from "@/lib/services/zoho.server";

/**
 * `GET` lists payments waiting for approval or failed.
 * `POST /api/v1/integrations/zoho/writes` — post a payment recorded here into
 * Zoho Books: `{payment_id, payment_mode}`. It waits for an owner or admin to
 * approve it, then goes out on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/writes/")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handleApi(
          { code: "writes_unavailable", message: "Couldn't load payments waiting for Zoho Books." },
          async () => {
            const caller = await resolveCaller();
            const ids = new URL(request.url).searchParams.get("payment_ids");
            return json(
              ids === null
                ? await listPendingWrites(caller, "zoho_writes")
                : await listPaymentWrites(caller, "zoho_writes", paymentIdsParam(ids)),
            );
          },
        ),
      POST: ({ request }) =>
        handleApi(
          {
            code: "queue_failed",
            message: "Couldn't queue that for Zoho Books. Please try again.",
          },
          async () =>
            json(await queuePayment(await resolveCaller(), await readJsonBody(request)), 201),
        ),
    },
  },
});
