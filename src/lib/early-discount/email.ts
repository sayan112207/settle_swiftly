/** The words a client gets about an offer. Pure, so the preview is the send. */

import { daysBetween } from "@/lib/early-discount/rules";
import { formatINR, formatShortDate } from "@/lib/format";

export type OfferEmailInput = {
  orgName: string;
  contactName: string;
  invoiceNumber: string;
  invoiceAmount: number;
  discount: number;
  dueDate: string;
  endsOn: string;
  today: string;
};

const money = (n: number) => formatINR(n.toFixed(2));

/** Subject and plain-text body of the offer email, and of its two-day nudge. */
export function offerEmail(input: OfferEmailInput): { subject: string; textBody: string } {
  const pay = money(input.invoiceAmount - input.discount);
  const by = formatShortDate(input.endsOn);
  const left = daysBetween(input.today, input.endsOn);
  return {
    subject: `${pay} if paid by ${by} (${input.invoiceNumber})`,
    textBody: [
      `Hi ${input.contactName.trim().split(/\s+/)[0]},`,
      ``,
      `${input.invoiceNumber} for ${money(input.invoiceAmount)} is due on ${formatShortDate(input.dueDate)}. ` +
        `If it reaches us by ${by}, you can pay ${pay} and we will issue a credit note for ${money(input.discount)}.`,
      ...(left <= 2
        ? [
            ``,
            left <= 0
              ? `The offer ends today.`
              : `The offer ends in ${left === 1 ? "1 day" : `${left} days`}.`,
          ]
        : []),
      ``,
      `Thank you,`,
      input.orgName,
    ].join("\n"),
  };
}
