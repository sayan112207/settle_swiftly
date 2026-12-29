import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";

import { AppButton } from "@/components/app/AppButton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatINR, formatShortDate } from "@/lib/format";
import { fromPaise, oldestFirst, splitProblem, toPaise, totals } from "@/lib/payments/split";
import type { MoneyEvent, PaymentQueue } from "@/lib/schemas/payment-queue";
import {
  addPayment,
  applyPayment,
  dismissPayment,
  paymentQueueKey,
  reversePayment,
} from "@/lib/services/payment-queue";

export const rupees = (paise: number) => formatINR(fromPaise(paise));

/** A queue write: refresh, say what happened, close. */
export function useQueueMutation<T>(
  run: (vars: T) => Promise<void>,
  done: string,
  after?: () => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      toast.success(done);
      after?.();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => client.invalidateQueries({ queryKey: paymentQueueKey }),
  });
}

function Shell({
  title,
  description,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-h-[90vh] max-w-2xl overflow-y-auto bg-card">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(event);
          }}
        >
          {children}
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Inputs = Record<string, { cash: string; tds: string }>;

/** Split one credit across a client's invoices, with TDS shown and confirmed by a person. */
export function ReviewDialog({
  event,
  queue,
  onClose,
}: {
  event: MoneyEvent;
  queue: PaymentQueue;
  onClose: () => void;
}) {
  const [accountId, setAccountId] = useState(event.account_id ?? "");
  const unapplied = event.amount_paise - event.applied_paise;
  const [inputs, setInputs] = useState<Inputs>(() =>
    Object.fromEntries(
      event.suggested.map((a) => [
        a.invoice_id,
        { cash: fromPaise(a.amount_paise), tds: a.tds_paise ? fromPaise(a.tds_paise) : "" },
      ]),
    ),
  );
  const invoices = queue.invoices.filter((i) => i.account_id === accountId && i.open_paise > 0);
  const parsed = invoices.map((invoice) => ({
    invoice_id: invoice.invoice_id,
    amount_paise: toPaise(inputs[invoice.invoice_id]?.cash ?? ""),
    tds_paise: toPaise(inputs[invoice.invoice_id]?.tds ?? ""),
  }));
  const unreadable = parsed.some((r) => r.amount_paise === null || r.tds_paise === null);
  const rows = parsed
    .map((r) => ({ ...r, amount_paise: r.amount_paise ?? 0, tds_paise: r.tds_paise ?? 0 }))
    .filter((r) => r.amount_paise > 0 || r.tds_paise > 0);
  const sum = totals(unapplied, rows);
  const problem = unreadable
    ? "Use numbers only, with up to two decimals."
    : splitProblem(unapplied, rows, invoices);
  const apply = useQueueMutation(
    () => applyPayment(event.id, accountId, rows),
    "Payment applied. Reminders for settled invoices stop.",
    onClose,
  );

  const set = (id: string, field: "cash" | "tds", value: string) =>
    setInputs((current) => ({
      ...current,
      [id]: { cash: "", tds: "", ...current[id], [field]: value },
    }));

  return (
    <Shell
      title={`Apply ${rupees(unapplied)}`}
      description={`${event.method} · ${formatShortDate(event.received_on)} · UTR ${event.utr}`}
      onClose={onClose}
      onSubmit={() => (problem ? null : apply.mutate(undefined))}
    >
      <p className="rounded-lg bg-alt px-4 py-3 text-prose font-semibold text-fg">{event.reason}</p>
      {event.account_id === null ? (
        <label className="block">
          <span className="text-body font-semibold text-fg">Which client paid?</span>
          <select
            className="field mt-1"
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setInputs({});
            }}
          >
            <option value="">Choose a client</option>
            {queue.accounts.map((account) => (
              <option key={account.account_id} value={account.account_id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {accountId && invoices.length === 0 ? (
        <p className="text-prose text-fg-soft">This client has no open invoices.</p>
      ) : null}
      {invoices.length > 0 ? (
        <>
          <AppButton
            variant="text"
            type="button"
            onClick={() =>
              setInputs(
                Object.fromEntries(
                  oldestFirst(unapplied, invoices).map((a) => [
                    a.invoice_id,
                    { cash: fromPaise(a.amount_paise), tds: "" },
                  ]),
                ),
              )
            }
          >
            Fill oldest first
          </AppButton>
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {invoices.map((invoice) => (
              <li
                key={invoice.invoice_id}
                className="grid grid-cols-2 items-end gap-3 px-4 py-3 sm:grid-cols-[1fr_9rem_8rem]"
              >
                <div className="col-span-2 sm:col-span-1">
                  <p className="text-body font-semibold text-fg">{invoice.number}</p>
                  <p className="text-prose text-fg-soft">
                    {rupees(invoice.open_paise)} owed · due {formatShortDate(invoice.due_date)}
                  </p>
                </div>
                {(["cash", "tds"] as const).map((field) => (
                  <label key={field} className="block">
                    <span className="text-prose text-fg-muted">
                      {field === "cash" ? "Payment" : "TDS deducted"}
                    </span>
                    <input
                      className="field tnum mt-1 text-right"
                      inputMode="decimal"
                      aria-label={`${field === "cash" ? "Payment" : "TDS"} for ${invoice.number}`}
                      value={inputs[invoice.invoice_id]?.[field] ?? ""}
                      onChange={(e) => set(invoice.invoice_id, field, e.target.value)}
                    />
                  </label>
                ))}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <dl className="grid grid-cols-3 gap-3 rounded-lg bg-alt px-4 py-3">
        {[
          ["Applied", sum.cash],
          ["TDS", sum.tds],
          ["Left on account", Math.max(sum.left, 0)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-prose text-fg-muted">{label}</dt>
            <dd className="tnum text-body font-semibold text-fg">{rupees(value as number)}</dd>
          </div>
        ))}
      </dl>
      {problem && rows.length > 0 ? (
        <p role="alert" className="text-prose font-semibold text-danger">
          {problem}
        </p>
      ) : null}
      <DialogFooter>
        <AppButton variant="secondary" type="button" onClick={onClose}>
          Cancel
        </AppButton>
        <AppButton type="submit" disabled={problem !== null} loading={apply.isPending}>
          {sum.tds > 0 ? "Apply with TDS" : "Apply payment"}
        </AppButton>
      </DialogFooter>
    </Shell>
  );
}

/** Undo an application; a receipt already in the books needs an explicit yes. */
export function ReverseDialog({ event, onClose }: { event: MoneyEvent; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const reverse = useQueueMutation(
    () => reversePayment(event.id, acknowledged),
    "Reversed. The invoices are open again.",
    onClose,
  );
  return (
    <Shell
      title={`Reverse ${rupees(event.applied_paise)}?`}
      description="The invoices reopen with their old balances and reminders start again."
      onClose={onClose}
      onSubmit={() => reverse.mutate(undefined)}
    >
      {event.in_books ? (
        <label className="flex gap-3 rounded-lg bg-warn-tint px-4 py-3 text-prose font-semibold text-warn">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          This receipt is already in your books. I will reverse it there myself.
        </label>
      ) : null}
      <DialogFooter>
        <AppButton variant="secondary" type="button" onClick={onClose}>
          Cancel
        </AppButton>
        <AppButton
          type="submit"
          disabled={event.in_books && !acknowledged}
          loading={reverse.isPending}
        >
          Reverse payment
        </AppButton>
      </DialogFooter>
    </Shell>
  );
}

/** Remove a credit that isn't a client payment. A reason is required. */
export function DismissDialog({ event, onClose }: { event: MoneyEvent; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const dismiss = useQueueMutation(
    () => dismissPayment(event.id, reason.trim()),
    "Dismissed.",
    onClose,
  );
  return (
    <Shell
      title={`Dismiss ${rupees(event.amount_paise)}?`}
      description="Use this for money that isn't a client payment."
      onClose={onClose}
      onSubmit={() => (reason.trim() ? dismiss.mutate(undefined) : null)}
    >
      <label className="block">
        <span className="text-body font-semibold text-fg">Reason</span>
        <input
          className="field mt-1"
          required
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <DialogFooter>
        <AppButton variant="secondary" type="button" onClick={onClose}>
          Cancel
        </AppButton>
        <AppButton type="submit" disabled={!reason.trim()} loading={dismiss.isPending}>
          Dismiss
        </AppButton>
      </DialogFooter>
    </Shell>
  );
}

/** Type in a credit from the bank statement. */
export function AddPaymentDialog({ queue, onClose }: { queue: PaymentQueue; onClose: () => void }) {
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [utr, setUtr] = useState("");
  const paise = toPaise(amount);
  const ready = accountId && date && paise !== null && paise > 0;
  const add = useQueueMutation(
    () =>
      addPayment({
        account_id: accountId,
        amount_paise: paise ?? 0,
        received_on: date,
        utr: utr.trim(),
      }),
    "Added to Needs review.",
    onClose,
  );
  return (
    <Shell
      title="Add a payment"
      description="For money you can see in your bank statement but not here."
      onClose={onClose}
      onSubmit={() => (ready ? add.mutate(undefined) : null)}
    >
      <label className="block">
        <span className="text-body font-semibold text-fg">Client</span>
        <select
          className="field mt-1"
          required
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">Choose a client</option>
          {queue.accounts.map((account) => (
            <option key={account.account_id} value={account.account_id}>
              {account.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-body font-semibold text-fg">Amount (₹)</span>
          <input
            className="field mt-1"
            inputMode="decimal"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="text-body font-semibold text-fg">Date received</span>
          <input
            className="field mt-1"
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>
      <label className="block">
        <span className="text-body font-semibold text-fg">UTR or reference</span>
        <input className="field mt-1" value={utr} onChange={(e) => setUtr(e.target.value)} />
      </label>
      <DialogFooter>
        <AppButton variant="secondary" type="button" onClick={onClose}>
          Cancel
        </AppButton>
        <AppButton type="submit" disabled={!ready} loading={add.isPending}>
          Add payment
        </AppButton>
      </DialogFooter>
    </Shell>
  );
}
