import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { invalidateAfterPaymentChange } from "@/lib/queries/payments";
import { fromPaise, oldestFirst, splitProblem, toPaise, totals } from "@/lib/payments/split";
import type { AccountPayment } from "@/lib/schemas/accounts";
import type { OpenInvoice } from "@/lib/schemas/payment-queue";
import {
  accountsQueryKeys,
  applyAccountPayment,
  getAccountInvoices,
  reverseAccountPayment,
} from "@/lib/services/accounts";

interface PaymentAllocationModalProps {
  open: boolean;
  payment: AccountPayment | null;
  accountId: string;
  onOpenChange: (open: boolean) => void;
}

type Inputs = Record<string, { cash: string; tds: string }>;

/** Integer paise as ₹ for the screen. */
const rupees = (paise: number) => formatINR(fromPaise(paise));

/**
 * Allocate a received payment across this account's open invoices, or look at
 * how one was split and reverse it.
 *
 * Each invoice takes cash and, separately, the TDS the client withheld on it.
 * The invoice is credited cash + TDS; TDS never comes out of the money that
 * arrived. Money not put on an invoice stays on the account as unapplied
 * credit and can be allocated later.
 */
export function PaymentAllocationModal({
  open,
  payment,
  accountId,
  onOpenChange,
}: PaymentAllocationModalProps) {
  if (!payment) return null;
  const canAllocate = payment.event_id !== null && toPaise(payment.unapplied) !== 0;
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : onOpenChange(false))}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-hidden flex flex-col">
        {canAllocate ? (
          <AllocateForm
            key={`${payment.payment_id}:${payment.unapplied}`}
            payment={payment}
            accountId={accountId}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <SplitView
            key={payment.payment_id}
            payment={payment}
            accountId={accountId}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The split form: cash and TDS per open invoice, checked here and again by the database. */
function AllocateForm({
  payment,
  accountId,
  onClose,
}: {
  payment: AccountPayment;
  accountId: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const eventId = payment.event_id ?? "";
  const unapplied = toPaise(payment.unapplied) ?? 0;
  const [inputs, setInputs] = useState<Inputs>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const invoicesQuery = useQuery({
    queryKey: accountsQueryKeys.invoices(accountId),
    queryFn: () => getAccountInvoices(accountId),
  });

  // The database takes one line per invoice per payment, so an invoice this
  // payment is already on isn't offered again; reverse to change it.
  const alreadyOn = useMemo(
    () => new Set(payment.allocations.map((a) => a.invoice_id)),
    [payment.allocations],
  );
  const invoices: OpenInvoice[] = useMemo(
    () =>
      (invoicesQuery.data?.groups ?? [])
        .flatMap((g) => g.invoices)
        .map((inv) => ({
          invoice_id: inv.invoice_id,
          account_id: accountId,
          number: inv.number,
          due_date: inv.due_date,
          open_paise: toPaise(inv.amount_outstanding) ?? 0,
        }))
        .filter((inv) => inv.open_paise > 0 && !alreadyOn.has(inv.invoice_id)),
    [invoicesQuery.data, accountId, alreadyOn],
  );

  const parsed = invoices
    .filter((inv) => selected.has(inv.invoice_id))
    .map((inv) => ({
      invoice_id: inv.invoice_id,
      amount_paise: toPaise(inputs[inv.invoice_id]?.cash ?? ""),
      tds_paise: toPaise(inputs[inv.invoice_id]?.tds ?? ""),
    }));
  const unreadable = parsed.some((r) => r.amount_paise === null || r.tds_paise === null);
  const rows = parsed
    .map((r) => ({ ...r, amount_paise: r.amount_paise ?? 0, tds_paise: r.tds_paise ?? 0 }))
    .filter((r) => r.amount_paise > 0 || r.tds_paise > 0);
  const sum = totals(unapplied, rows);
  const problem = unreadable
    ? "Use numbers only, with up to two decimals."
    : splitProblem(unapplied, rows, invoices);

  const apply = useMutation({
    mutationFn: () => applyAccountPayment(accountId, eventId, rows),
    onSuccess: () => {
      toast.success(
        sum.left > 0
          ? `Allocated. ${rupees(sum.left)} stays on the account to allocate later.`
          : "Allocated. Reminders stop for invoices that are now settled.",
      );
      onClose();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidateAfterPaymentChange(client),
  });

  // A refetch after another person's change can close an invoice; drop it.
  useEffect(() => {
    const open = new Set(invoices.map((i) => i.invoice_id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => open.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [invoices]);

  const cashLeftFor = (invoiceId: string) =>
    unapplied -
    rows.filter((r) => r.invoice_id !== invoiceId).reduce((s, r) => s + r.amount_paise, 0);

  const toggle = (invoice: OpenInvoice) => {
    const on = !selected.has(invoice.invoice_id);
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(invoice.invoice_id);
      else next.delete(invoice.invoice_id);
      return next;
    });
    const cash = on
      ? Math.max(0, Math.min(invoice.open_paise, cashLeftFor(invoice.invoice_id)))
      : 0;
    setInputs((current) => ({
      ...current,
      [invoice.invoice_id]: { cash: on && cash > 0 ? fromPaise(cash) : "", tds: "" },
    }));
  };

  const set = (id: string, field: "cash" | "tds", value: string) => {
    setSelected((current) => (current.has(id) ? current : new Set(current).add(id)));
    setInputs((current) => ({
      ...current,
      [id]: { cash: "", tds: "", ...current[id], [field]: value },
    }));
  };

  const fillOldestFirst = () => {
    const fill = oldestFirst(unapplied, invoices);
    setSelected(new Set(fill.map((a) => a.invoice_id)));
    setInputs(
      Object.fromEntries(
        fill.map((a) => [a.invoice_id, { cash: fromPaise(a.amount_paise), tds: "" }]),
      ),
    );
  };

  const alreadyApplied = (toPaise(payment.amount) ?? 0) - unapplied;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!problem) apply.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>Allocate payment</DialogTitle>
        <DialogDescription>
          {formatINR(payment.amount)} received · {payment.source} · {formatShortDate(payment.date)}
          {alreadyApplied > 0 ? ` · ${rupees(unapplied)} left to allocate` : null}
        </DialogDescription>
      </DialogHeader>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-2">
        {payment.allocations.length > 0 ? (
          <div className="rounded-lg bg-subtle px-4 py-3 text-prose text-fg">
            Already on{" "}
            {payment.allocations
              .map(
                (a) =>
                  `${a.invoice_number} (${formatINR(a.amount)}${
                    toPaise(a.tds) ? ` + ${formatINR(a.tds)} TDS` : ""
                  })`,
              )
              .join(", ")}
            .
          </div>
        ) : null}

        {invoicesQuery.isPending ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded bg-subtle" />
            ))}
          </div>
        ) : invoicesQuery.isError ? (
          <div className="flex items-center gap-3">
            <p className="text-prose font-semibold text-danger">
              Couldn't load this account's invoices.
            </p>
            <AppButton
              variant="secondary"
              type="button"
              onClick={() => void invoicesQuery.refetch()}
            >
              Retry
            </AppButton>
          </div>
        ) : invoices.length === 0 ? (
          <p className="text-prose text-fg-muted">
            This account has no open invoices to put this payment on.
          </p>
        ) : (
          <>
            <AppButton variant="text" type="button" onClick={fillOldestFirst}>
              Fill oldest first
            </AppButton>
            <ul className="divide-y divide-hairline rounded-lg border border-hairline">
              {invoices.map((invoice) => {
                const id = invoice.invoice_id;
                const on = selected.has(id);
                const cash = toPaise(inputs[id]?.cash ?? "") ?? 0;
                const rest = invoice.open_paise - cash;
                return (
                  <li key={id} className="px-4 py-3">
                    <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_9rem_8rem]">
                      <label className="col-span-2 flex cursor-pointer items-start gap-3 sm:col-span-1">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => toggle(invoice)}
                          className="mt-1 h-4 w-4 accent-accent"
                        />
                        <span>
                          <span className="block text-body font-semibold text-fg">
                            {invoice.number}
                          </span>
                          <span className="block text-prose text-fg-muted">
                            {rupees(invoice.open_paise)} owed · due{" "}
                            {formatShortDate(invoice.due_date)}
                          </span>
                        </span>
                      </label>
                      {(["cash", "tds"] as const).map((field) => (
                        <label key={field} className="block">
                          <span className="text-prose text-fg-muted">
                            {field === "cash" ? "Payment" : "TDS deducted"}
                          </span>
                          <input
                            className="field tnum mt-1 text-right"
                            inputMode="decimal"
                            aria-label={`${field === "cash" ? "Payment" : "TDS"} for ${invoice.number}`}
                            value={inputs[id]?.[field] ?? ""}
                            onChange={(e) => set(id, field, e.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                    {on && cash > 0 && rest > 0 ? (
                      <AppButton
                        variant="text"
                        type="button"
                        className="mt-1 sm:ml-7"
                        onClick={() => set(id, "tds", fromPaise(rest))}
                      >
                        Count the other {rupees(rest)} as TDS
                      </AppButton>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <dl className="grid grid-cols-3 gap-3 rounded-lg bg-subtle px-4 py-3">
          {(
            [
              ["Allocated", sum.cash],
              ["TDS", sum.tds],
              ["Left on account", Math.max(sum.left, 0)],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-prose text-fg-muted">{label}</dt>
              <dd className="tnum text-body font-semibold text-fg">{rupees(value)}</dd>
            </div>
          ))}
        </dl>
        {problem && rows.length > 0 ? (
          <p role="alert" className="text-prose font-semibold text-danger">
            {problem}
          </p>
        ) : sum.left > 0 && rows.length > 0 ? (
          <p className="text-prose text-fg-muted">
            {rupees(sum.left)} stays on this account as unapplied credit. You can allocate it later.
          </p>
        ) : null}
      </div>

      <DialogFooter className="border-t border-hairline px-6 py-4">
        <AppButton variant="secondary" type="button" onClick={onClose}>
          Cancel
        </AppButton>
        <AppButton type="submit" disabled={problem !== null} loading={apply.isPending}>
          {sum.tds > 0 ? "Apply with TDS" : "Apply"}
        </AppButton>
      </DialogFooter>
    </form>
  );
}

/** How a payment was split, with Reverse for one received here. */
function SplitView({
  payment,
  accountId,
  onClose,
}: {
  payment: AccountPayment;
  accountId: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const eventId = payment.event_id;
  const reverse = useMutation({
    mutationFn: () => reverseAccountPayment(accountId, eventId ?? "", acknowledged),
    onSuccess: () => {
      toast.success("Reversed. The invoices are open again and reminders restart.");
      onClose();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidateAfterPaymentChange(client),
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Payment split</DialogTitle>
        <DialogDescription>
          {formatINR(payment.amount)} received · {payment.source} · {formatShortDate(payment.date)}
        </DialogDescription>
      </DialogHeader>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-2">
        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {payment.allocations.map((a) => (
            <li key={a.invoice_id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-body font-semibold text-fg">{a.invoice_number}</span>
              <span className="tnum text-body text-fg">
                {formatINR(a.amount)}
                {toPaise(a.tds) ? (
                  <span className="text-fg-muted"> + {formatINR(a.tds)} TDS</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-prose text-fg-muted">{payment.status_label}</p>
        {eventId === null ? (
          <p className="text-prose text-fg-muted">
            This payment came in from your books or an import, so any change to it is made there.
          </p>
        ) : null}
        {confirming && payment.in_books ? (
          <label className="flex gap-3 rounded-lg bg-warn-tint px-4 py-3 text-prose font-semibold text-warn">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            This receipt is already in your books. I will reverse it there myself.
          </label>
        ) : null}
        {confirming ? (
          <p className="text-prose text-fg">
            Reverse {formatINR(payment.amount)} across {payment.allocations.length} invoice
            {payment.allocations.length === 1 ? "" : "s"}? Their balances go back to what they were
            and reminders start again.
          </p>
        ) : null}
      </div>

      <DialogFooter className="border-t border-hairline px-6 py-4">
        {eventId !== null && payment.is_applied && !confirming ? (
          <AppButton
            variant="secondary"
            type="button"
            className="text-danger"
            onClick={() => setConfirming(true)}
          >
            Reverse this allocation
          </AppButton>
        ) : null}
        {confirming ? (
          <>
            <AppButton variant="secondary" type="button" onClick={() => setConfirming(false)}>
              Keep it
            </AppButton>
            <AppButton
              type="button"
              disabled={payment.in_books && !acknowledged}
              loading={reverse.isPending}
              onClick={() => reverse.mutate()}
            >
              Reverse allocation
            </AppButton>
          </>
        ) : (
          <AppButton variant="secondary" type="button" onClick={onClose}>
            Close
          </AppButton>
        )}
      </DialogFooter>
    </>
  );
}
