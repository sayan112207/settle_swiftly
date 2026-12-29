import { AppButton } from "@/components/app/AppButton";
import { useOfferAction } from "@/components/app/discounts/useOfferAction";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { creditSplit, type DiscountPolicy } from "@/lib/early-discount/rules";
import { formatINR, formatShortDate } from "@/lib/format";
import type { OfferView } from "@/lib/services/discounts";
import { featureErrorMessage } from "@/lib/services/feature-api";

const money = (n: number) => formatINR(n.toFixed(2));

/** The money is in: give the discount and draft the note, or refuse it. */
export function ClaimDialog({
  offer,
  policy,
  isOwner,
  onClose,
}: {
  offer: OfferView;
  policy: DiscountPolicy;
  isOwner: boolean;
  onClose: () => void;
}) {
  const act = useOfferAction(offer.invoice_id, onClose);
  const late = offer.state === "late";
  const credit = Math.min(offer.amount, offer.invoice_amount - offer.paid);
  const split = creditSplit(credit, policy.note_type, policy.gst_rate);
  const rows: [string, number][] = [
    ["Cash received", offer.paid],
    ["Credit note: value", split.value],
    ...(policy.note_type === "gst"
      ? ([[`Credit note: GST ${policy.gst_rate}%`, split.gst]] as [string, number][])
      : []),
    ["Left to pay", offer.invoice_amount - offer.paid - split.total],
  ];

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-w-md bg-card">
        <DialogTitle className="text-section font-bold text-fg">
          {late ? "Paid after the offer ended" : "Discount earned"}
        </DialogTitle>
        <DialogDescription className="text-prose text-fg-soft">
          {offer.invoice_number} · {offer.account_name} · offer end date{" "}
          {formatShortDate(offer.ends_on)}
        </DialogDescription>
        <dl className="space-y-2 rounded-card border border-hairline p-4">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 text-body">
              <dt className="text-fg-soft">{label}</dt>
              <dd className="tnum font-bold text-fg">{money(value)}</dd>
            </div>
          ))}
        </dl>
        {late ? (
          <p className="rounded-lg bg-warn-tint px-3 py-2 text-prose text-warn">
            {money(offer.amount)} stays open unless an owner allows the discount.
          </p>
        ) : policy.note_type === "gst" ? (
          <p className="rounded-lg bg-warn-tint px-3 py-2 text-prose text-warn">
            The client must reverse the input tax credit on this note for your GST to reduce.
          </p>
        ) : null}
        {act.isError ? (
          <p role="alert" className="text-prose text-danger">
            {featureErrorMessage(act.error, "Couldn't do that. Please try again.")}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <AppButton
            variant="secondary"
            disabled={act.isPending}
            onClick={() => act.mutate({ action: "refuse" })}
          >
            Refuse: keep {money(offer.amount)} open
          </AppButton>
          <AppButton
            loading={act.isPending}
            disabled={late && !isOwner}
            title={late && !isOwner ? "Only an owner can allow this" : undefined}
            onClick={() => act.mutate({ action: late ? "allow" : "apply" })}
          >
            {late ? "Allow and draft credit note" : "Apply and draft credit note"}
          </AppButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
