import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import {
  AddPaymentDialog,
  DismissDialog,
  ReverseDialog,
  ReviewDialog,
  rupees,
  useQueueMutation,
} from "@/components/app/payments/PaymentDialogs";
import { formatShortDate } from "@/lib/format";
import type { MoneyEvent, PaymentQueue, QueueStatus } from "@/lib/schemas/payment-queue";
import { applyPayment, keepPayment } from "@/lib/services/payment-queue";

const TABS: { id: QueueStatus; label: string; empty: string }[] = [
  { id: "confident", label: "Confident", empty: "No confident matches waiting." },
  { id: "review", label: "Needs review", empty: "Nothing needs a decision." },
  { id: "unmatched", label: "Unmatched", empty: "Every credit has a client." },
  { id: "applied", label: "Applied", empty: "Nothing applied yet." },
  { id: "on_account", label: "On account", empty: "No advances or leftovers." },
];

type Open = { kind: "review" | "reverse" | "dismiss"; event: MoneyEvent } | { kind: "add" } | null;

/** One queue for the organisation: what arrived, why it sits where it does, what to do. */
export function PaymentQueueView({ queue, canEdit }: { queue: PaymentQueue; canEdit: boolean }) {
  const [tab, setTab] = useState<QueueStatus>("confident");
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const rows = queue.events.filter((event) => event.status === tab);
  const confident = queue.events.filter((e) => e.status === "confident" && e.account_id);
  const applyAll = useQueueMutation(async () => {
    for (const [done, event] of confident.entries()) {
      try {
        await applyPayment(event.id, event.account_id!, event.suggested);
      } catch (error) {
        const why = error instanceof Error ? error.message : "Something went wrong.";
        throw new Error(`Applied ${done} of ${confident.length}. ${why}`);
      }
    }
  }, "Confident payments applied.");
  const keep = useQueueMutation(keepPayment, "Kept on account.");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-prose text-fg-soft">
          {canEdit
            ? "Nothing is applied until you say so."
            : "You can view payments. An owner or admin applies them."}
        </p>
        {canEdit ? (
          <div className="flex gap-2">
            <AppButton variant="secondary" onClick={() => setOpen({ kind: "add" })}>
              Add payment
            </AppButton>
            {tab === "confident" && confident.length > 0 ? (
              <AppButton loading={applyAll.isPending} onClick={() => applyAll.mutate(undefined)}>
                Apply {confident.length} confident {confident.length === 1 ? "payment" : "payments"}
              </AppButton>
            ) : null}
          </div>
        ) : null}
      </div>

      <div role="tablist" className="flex gap-6 overflow-x-auto border-b border-hairline">
        {TABS.map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(item.id)}
              className={`cursor-pointer border-b-2 py-3 text-body font-semibold whitespace-nowrap ${
                selected ? "border-b-accent text-fg" : "border-b-transparent text-fg-muted"
              }`}
            >
              {item.label}{" "}
              <span className="tnum">
                {queue.events.filter((e) => e.status === item.id).length}
              </span>
            </button>
          );
        })}
      </div>

      {rows.length === 0 ? (
        <p className="rounded-card border border-hairline bg-card p-8 text-center text-body text-fg-soft">
          {TABS.find((t) => t.id === tab)!.empty}
        </p>
      ) : (
        <ul className="divide-y divide-hairline rounded-card border border-hairline bg-card">
          {rows.map((event) => (
            <li key={event.id} className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="min-w-0 flex-1 basis-72">
                <p className="text-body font-semibold text-fg">
                  <span className="tnum">{rupees(event.amount_paise)}</span>
                  {" · "}
                  {event.account_name ?? "Client unknown"}
                </p>
                <p className="mt-1 text-prose text-fg">{event.reason}</p>
                <p className="mt-1 truncate text-prose text-fg-muted">
                  {formatShortDate(event.received_on)} · {event.method} · UTR {event.utr}
                  {event.narration ? ` · “${event.narration}”` : ""}
                </p>
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-2">
                  {event.status !== "applied" ? (
                    <AppButton
                      variant="secondary"
                      onClick={() => setOpen({ kind: "review", event })}
                    >
                      {event.status === "unmatched" ? "Assign" : "Review"}
                    </AppButton>
                  ) : null}
                  {event.applied_paise > 0 ? (
                    <AppButton
                      variant="secondary"
                      onClick={() => setOpen({ kind: "reverse", event })}
                    >
                      Reverse
                    </AppButton>
                  ) : null}
                  {event.account_id && ["confident", "review"].includes(event.status) ? (
                    <AppButton
                      variant="text"
                      disabled={keep.isPending}
                      onClick={() => keep.mutate(event.id)}
                    >
                      Keep on account
                    </AppButton>
                  ) : null}
                  {event.applied_paise === 0 && ["review", "unmatched"].includes(event.status) ? (
                    <AppButton variant="text" onClick={() => setOpen({ kind: "dismiss", event })}>
                      Dismiss
                    </AppButton>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {open?.kind === "add" ? <AddPaymentDialog queue={queue} onClose={close} /> : null}
      {open?.kind === "review" ? (
        <ReviewDialog event={open.event} queue={queue} onClose={close} />
      ) : null}
      {open?.kind === "reverse" ? <ReverseDialog event={open.event} onClose={close} /> : null}
      {open?.kind === "dismiss" ? <DismissDialog event={open.event} onClose={close} /> : null}
    </div>
  );
}
