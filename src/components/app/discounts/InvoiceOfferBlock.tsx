import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { AppSkeleton } from "@/components/app/AppSkeleton";
import { ClaimDialog } from "@/components/app/discounts/ClaimDialog";
import { OfferBadge } from "@/components/app/discounts/OfferBadge";
import { useOfferAction } from "@/components/app/discounts/useOfferAction";
import { addDays } from "@/lib/early-discount/rules";
import { formatINR, formatShortDate } from "@/lib/format";
import {
  getInvoiceOffer,
  invoiceOfferKey,
  type InvoiceOffer,
  type OfferView,
} from "@/lib/services/discounts";
import { featureErrorMessage } from "@/lib/services/feature-api";

const money = (n: number) => formatINR(n.toFixed(2));
const HEADING = "text-xs font-semibold uppercase text-gray-600";

/**
 * The early payment discount on one invoice, inside its side panel. Says
 * nothing at all until the org has switched discounts on or made an offer.
 */
export function InvoiceOfferBlock({ invoiceId, isOwner }: { invoiceId: string; isOwner: boolean }) {
  const query = useQuery({
    queryKey: invoiceOfferKey(invoiceId),
    queryFn: () => getInvoiceOffer(invoiceId),
    retry: false,
  });
  if (query.isPending) return <AppSkeleton className="h-24 w-full" />;
  if (query.isError) return null;
  if (!query.data.offer && !query.data.policy.enabled) return null;
  return <Block invoiceId={invoiceId} data={query.data} isOwner={isOwner} />;
}

function Block({
  invoiceId,
  data,
  isOwner,
}: {
  invoiceId: string;
  data: InvoiceOffer;
  isOwner: boolean;
}) {
  const { offer } = data;
  const act = useOfferAction(invoiceId);
  const [deciding, setDeciding] = useState(false);
  const canOffer = (!offer || offer.state === "withdrawn") && data.ineligible === null;
  const quotable = offer?.state === "open" || offer?.state === "ending";

  return (
    <section aria-label="Early payment discount" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className={HEADING}>Early payment discount</h3>
        {offer ? <OfferBadge offer={offer} today={data.today} /> : null}
      </div>

      {offer ? <Figures offer={offer} /> : null}
      {!offer || offer.state === "withdrawn" ? (
        <p className="text-sm text-gray-600">
          {data.ineligible ??
            `${data.policy.percent}% off if paid within ${data.policy.days} days of the invoice date.`}
        </p>
      ) : null}
      {offer?.credit_note ? <CreditNote invoiceId={invoiceId} offer={offer} /> : null}

      {data.email ? (
        <details className="rounded-lg border border-gray-200">
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-gray-900">
            What the client receives
          </summary>
          <div className="space-y-2 border-t border-gray-200 bg-gray-50 px-3 py-3 text-sm text-gray-700">
            <p className="text-xs text-gray-600">To {data.email.to}</p>
            <p className="font-semibold text-gray-900">{data.email.subject}</p>
            <p className="whitespace-pre-line">{data.email.textBody}</p>
          </div>
        </details>
      ) : null}
      {quotable && !data.email ? (
        <p className="text-sm text-gray-600">Add an email contact to send this offer.</p>
      ) : null}

      {act.isError ? (
        <p role="alert" className="text-sm text-danger">
          {featureErrorMessage(act.error, "Couldn't do that. Please try again.")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canOffer ? (
          <AppButton loading={act.isPending} onClick={() => act.mutate({ action: "create" })}>
            Offer discount
          </AppButton>
        ) : null}
        {data.email ? (
          <AppButton loading={act.isPending} onClick={() => act.mutate({ action: "send" })}>
            {offer?.sent_at ? "Send again" : "Send offer email"}
          </AppButton>
        ) : null}
        {quotable || offer?.state === "grace" ? (
          <AppButton
            variant="secondary"
            disabled={act.isPending}
            onClick={() => act.mutate({ action: "withdraw" })}
          >
            Withdraw offer
          </AppButton>
        ) : null}
        {offer?.state === "claimed" || offer?.state === "late" ? (
          <AppButton onClick={() => setDeciding(true)}>Review payment</AppButton>
        ) : null}
      </div>

      {deciding && offer ? (
        <ClaimDialog
          offer={offer}
          policy={data.policy}
          isOwner={isOwner}
          onClose={() => setDeciding(false)}
        />
      ) : null}
    </section>
  );
}

/** Total, discount, what to pay by when, and what is owed after. */
function Figures({ offer }: { offer: OfferView }) {
  return (
    <dl className="space-y-2 text-sm">
      <div className="flex justify-between">
        <dt className="text-gray-600">Invoice total</dt>
        <dd className="tnum font-semibold text-gray-900">{money(offer.invoice_amount)}</dd>
      </div>
      <div className="flex justify-between">
        <dt className="text-gray-600">Discount {offer.percent}%</dt>
        <dd className="tnum font-semibold text-gray-900">− {money(offer.amount)}</dd>
      </div>
      <div className="flex justify-between border-t border-gray-200 pt-2">
        <dt className="font-semibold text-gray-900">Pay by {formatShortDate(offer.ends_on)}</dt>
        <dd className="tnum font-bold text-accent">{money(offer.invoice_amount - offer.amount)}</dd>
      </div>
      <div className="flex justify-between">
        <dt className="text-gray-600">From {formatShortDate(addDays(offer.ends_on, 1))}</dt>
        <dd className="tnum text-gray-600">{money(offer.invoice_amount)}</dd>
      </div>
    </dl>
  );
}

/** The drafted note, and where its number from the books goes. */
function CreditNote({ invoiceId, offer }: { invoiceId: string; offer: OfferView }) {
  const note = offer.credit_note!;
  const [number, setNumber] = useState("");
  const act = useOfferAction(invoiceId);
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 p-3">
      <p className="text-sm font-semibold text-gray-900">
        Credit note {note.status === "issued" ? note.number : "(draft)"} · {money(note.total)}
      </p>
      <p className="text-sm text-gray-600">
        {note.note_type === "gst"
          ? `Value ${money(note.value)} + GST ${money(note.gst)}`
          : "Commercial credit note, no GST"}
      </p>
      {note.status === "draft" ? (
        <div className="flex gap-2">
          <input
            className="field"
            aria-label="Credit note number"
            placeholder="Number from your books"
            maxLength={40}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
          <AppButton
            variant="secondary"
            loading={act.isPending}
            disabled={!number.trim()}
            className="shrink-0 whitespace-nowrap"
            onClick={() => act.mutate({ action: "issue", number: number.trim() })}
          >
            Mark issued
          </AppButton>
        </div>
      ) : null}
      {act.isError ? (
        <p role="alert" className="text-sm text-danger">
          {featureErrorMessage(act.error, "Couldn't save that. Please try again.")}
        </p>
      ) : null}
    </div>
  );
}
