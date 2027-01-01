import type { ReactNode } from "react";
import { AppButton } from "@/components/app/AppButton";
import type { AccountPayment } from "@/lib/schemas/accounts";
import { formatINR, formatShortDate, isZeroMoney } from "@/lib/format";

interface PaymentCardProps {
  payment: AccountPayment;
  isSelected?: boolean;
  onSelect?: () => void;
  onAllocate?: () => void;
  onAdjust?: () => void;
  onDismiss?: () => void;
  onViewSplit?: () => void;
  /** Extra strip under the actions, such as write-back to the books. */
  footer?: ReactNode;
}

const BADGES = {
  partly: { label: "Part allocated", bg: "bg-warn-tint", color: "text-warn" },
  unapplied: { label: "Not allocated", bg: "bg-error-tint", color: "text-danger" },
} as const;

/** Displays a received payment with amount, date, reference, the invoices it was applied to, shortfall notes, and its actions: allocate, view split (and reverse from there), dismiss. Selection state highlights for keyboard navigation. */
export function PaymentCard({
  payment,
  isSelected = false,
  onSelect,
  onAllocate,
  onAdjust,
  onDismiss,
  onViewSplit,
  footer,
}: PaymentCardProps) {
  // A warn-toned TDS label gets its own callout below, so the matched-invoice
  // line leaves it out rather than printing it twice.
  const showTdsNote = payment.status_tone === "warn" && payment.status_label.includes("TDS");
  const firstAllocation = payment.allocations[0];
  const moreInvoices = payment.allocations.length - 1;
  const partly = payment.is_applied && !isZeroMoney(payment.unapplied);
  const badge = !payment.is_applied ? BADGES.unapplied : partly ? BADGES.partly : null;
  // Only a payment received here, with nothing on an invoice yet, can be dismissed.
  const canDismiss = payment.event_id !== null && !payment.is_applied;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && isSelected) {
      e.preventDefault();
      if (payment.action_kind === "allocate") onAllocate?.();
      else onViewSplit?.();
    }
  };

  return (
    <div
      className={`rounded-card border p-5 transition-colors ${
        isSelected ? "border-accent bg-accent-tint" : "border-hairline bg-card hover:bg-hovered"
      }`}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={isSelected ? 0 : -1}
    >
      {/* Header: Amount, Date, and Confidence Badge */}
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0">
          <div className="tnum text-metric font-bold text-fg mb-0.5">
            {formatINR(payment.amount)} received · {formatShortDate(payment.date)}
          </div>
          {/* Source and reference (already labelled, e.g. "UTR …", "Cheque …") */}
          <div className="text-prose text-fg-muted truncate" title={payment.source}>
            {payment.source}
            {payment.reference ? ` · ${payment.reference}` : null}
          </div>
        </div>
        {badge ? (
          <div
            className={`${badge.bg} ${badge.color} text-prose font-semibold px-3 py-1 rounded-full flex-shrink-0`}
          >
            {badge.label}
          </div>
        ) : null}
      </div>

      {/* Matched Invoice Box */}
      {firstAllocation && (
        <div className="bg-subtle rounded-lg p-3 mb-3">
          <div className="text-body text-fg">
            Applied to <span className="font-semibold">{firstAllocation.invoice_number}</span>
            {moreInvoices > 0 ? (
              <span className="text-fg-muted">
                {" "}
                and {moreInvoices} more invoice{moreInvoices === 1 ? "" : "s"}
              </span>
            ) : (
              <>
                <span className="text-fg-muted"> · </span>
                <span className="tnum font-semibold text-fg">
                  {formatINR(firstAllocation.amount)}
                </span>
                {!isZeroMoney(firstAllocation.tds) ? (
                  <span className="tnum text-fg-muted">
                    {" "}
                    + {formatINR(firstAllocation.tds)} TDS
                  </span>
                ) : null}
              </>
            )}
            {payment.status_label && !showTdsNote && (
              <>
                <span className="text-fg-muted"> · </span>
                <span
                  className={
                    payment.status_tone === "danger"
                      ? "tnum font-semibold text-danger"
                      : payment.status_tone === "warn"
                        ? "tnum font-semibold text-warn"
                        : "text-fg-muted"
                  }
                >
                  {payment.status_label}
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Shortfall/TDS Note (if applicable) */}
      {showTdsNote && (
        <div className="bg-warn-tint border border-warn-edge rounded-lg p-3 mb-3 text-prose font-semibold text-warn">
          {payment.status_label}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap gap-2" onClick={(event) => event.stopPropagation()}>
        {payment.action_kind === "allocate" && (
          <AppButton variant="primary" onClick={onAllocate}>
            {payment.action_label}
          </AppButton>
        )}
        {payment.action_kind === "adjust" && (
          <AppButton variant="secondary" onClick={onAdjust}>
            {payment.action_label}
          </AppButton>
        )}
        {(payment.action_kind === "view_split" || partly) && (
          <AppButton variant="secondary" onClick={onViewSplit}>
            View split
          </AppButton>
        )}
        {canDismiss && (
          <AppButton variant="secondary" onClick={onDismiss}>
            Dismiss
          </AppButton>
        )}
      </div>

      {/* Clicks and keys here must not select or allocate the card. */}
      {footer ? (
        <div
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {footer}
        </div>
      ) : null}
    </div>
  );
}
