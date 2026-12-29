import { createFileRoute } from "@tanstack/react-router";

import {
  listPaymentWrites,
  listPendingWrites,
  paymentIdsParam,
} from "@/lib/services/pending-writes.server";
import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { queueReceipt } from "@/lib/services/tally.server";

/**
 * `GET` lists payments waiting for approval or failed.
 * `POST /api/v1/integrations/tally/writes` — post a payment recorded here into
 * Tally as a receipt: `{payment_id, deposit_ledger}`. It waits for an owner or
 * admin to approve it, then goes out on the next sync pass.
 */
export const Route = createFileRoute("/api/v1/integrations/tally/writes/")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handleApi(
          { code: "writes_unavailable", message: "Couldn't load payments waiting for Tally." },
          async () => {
            const caller = await resolveCaller();
            const ids = new URL(request.url).searchParams.get("payment_ids");
            return json(
              ids === null
                ? await listPendingWrites(caller, "tally_writes")
                : await listPaymentWrites(caller, "tally_writes", paymentIdsParam(ids)),
            );
          },
        ),
      POST: ({ request }) =>
        handleApi(
          { code: "queue_failed", message: "Couldn't queue that for Tally. Please try again." },
          async () =>
            json(await queueReceipt(await resolveCaller(), await readJsonBody(request)), 201),
        ),
    },
  },
});
