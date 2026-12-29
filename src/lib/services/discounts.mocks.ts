/** Sample offers for the mock build, shaped like the PRD's worked example. */

import { offerEmail } from "@/lib/early-discount/email";
import { addDays, DEFAULT_POLICY } from "@/lib/early-discount/rules";
import type { Discounts, InvoiceOffer, OfferView } from "@/lib/schemas/discounts";

/** One open offer and one waiting to be applied, dated around `today`. */
export function sampleDiscounts(today: string): Discounts {
  const offer = (over: Partial<OfferView>): OfferView => ({
    id: "sample-offer-1061",
    invoice_id: "sample-1061",
    invoice_number: "INV-1061",
    account_name: "Meridian Industries Pvt Ltd",
    invoice_amount: 64000,
    percent: 2,
    amount: 1280,
    ends_on: addDays(today, 5),
    pay_by: addDays(today, 6),
    state: "open",
    paid: 0,
    sent_at: null,
    credit_note: null,
    ...over,
  });
  return {
    today,
    policy: { ...DEFAULT_POLICY, enabled: true },
    offers: [
      offer({}),
      offer({
        id: "sample-offer-1054",
        invoice_id: "sample-1054",
        invoice_number: "INV-1054",
        account_name: "Anand & Sons Traders",
        invoice_amount: 48000,
        amount: 960,
        state: "claimed",
        paid: 47040,
      }),
    ],
  };
}

/** What the invoice panel reads for one of the sample invoices. */
export function sampleInvoiceOffer(data: Discounts, invoiceId: string): InvoiceOffer {
  const offer = data.offers.find((o) => o.invoice_id === invoiceId) ?? null;
  const quotable = offer?.state === "open" || offer?.state === "ending";
  return {
    today: data.today,
    policy: data.policy,
    offer,
    ineligible: offer ? null : "Grade C clients aren't offered the discount.",
    email:
      offer && quotable
        ? {
            to: "anita@meridian.example",
            ...offerEmail({
              orgName: "Northwind Studio",
              contactName: "Anita Rao",
              invoiceNumber: offer.invoice_number,
              invoiceAmount: offer.invoice_amount,
              discount: offer.amount,
              dueDate: addDays(data.today, 25),
              endsOn: offer.ends_on,
              today: data.today,
            }),
          }
        : null,
  };
}
