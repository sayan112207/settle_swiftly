import { createFileRoute } from "@tanstack/react-router";

import { requireId } from "@/lib/services/accounts-api.server";
import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { actOnOffer, buildInvoiceOffer } from "@/lib/services/discounts.server";

/** `GET` and `POST /api/v1/invoices/{id}/offer`. */
export const Route = createFileRoute("/api/v1/invoices/$invoiceId/offer")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "load_failed", message: "Couldn't load the offer. Please try again." },
          async () => json(await buildInvoiceOffer(requireId(params.invoiceId))),
        ),
      POST: ({ params, request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't do that. Please try again." },
          async () => {
            await actOnOffer(requireId(params.invoiceId), await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
