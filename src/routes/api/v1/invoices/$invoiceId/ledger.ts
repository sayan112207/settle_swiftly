import { createFileRoute } from "@tanstack/react-router";

import { requireId } from "@/lib/services/accounts-api.server";
import { handleApi, json } from "@/lib/services/api.server";
import { buildInvoiceLedger } from "@/lib/services/notes.server";

/** `GET /api/v1/invoices/{id}/ledger`. */
export const Route = createFileRoute("/api/v1/invoices/$invoiceId/ledger")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "load_failed", message: "Couldn't load the ledger. Please try again." },
          async () => json(await buildInvoiceLedger(requireId(params.invoiceId))),
        ),
    },
  },
});
