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
import { formatINR } from "@/lib/format";
import { toPaise } from "@/lib/payments/split";
import { invalidateAfterPaymentChange } from "@/lib/queries/payments";
import type { AccountPayment } from "@/lib/schemas/accounts";
import { addAccountPayment, dismissAccountPayment } from "@/lib/services/accounts";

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
  onSubmit: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4 px-6 pb-2"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {children}
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Type in a payment from the bank statement; it lands on this account ready to allocate. */
export function AddAccountPaymentDialog({
  accountId,
  accountName,
  onClose,
}: {
  accountId: string;
  accountName: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [utr, setUtr] = useState("");
  const paise = toPaise(amount);
  const ready = date !== "" && paise !== null && paise > 0;
  const add = useMutation({
    mutationFn: () =>
      addAccountPayment(accountId, {
        amount_paise: paise ?? 0,
        received_on: date,
        utr: utr.trim(),
      }),
    onSuccess: () => {
      toast.success("Payment added. Allocate it to this account's invoices.");
      onClose();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidateAfterPaymentChange(client),
  });
  return (
    <Shell
      title="Add a payment"
      description={`Money from ${accountName} that you can see in your bank statement.`}
      onClose={onClose}
      onSubmit={() => (ready ? add.mutate() : null)}
    >
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-body font-semibold text-fg">Amount (₹)</span>
          <input
            className="field tnum mt-1"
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
        <input
          className="field mt-1"
          maxLength={80}
          value={utr}
          onChange={(e) => setUtr(e.target.value)}
        />
      </label>
      {amount !== "" && paise === null ? (
        <p role="alert" className="text-prose font-semibold text-danger">
          Use numbers only, with up to two decimals.
        </p>
      ) : null}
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

/** Remove money that isn't this client's payment. A reason is required. */
export function DismissAccountPaymentDialog({
  accountId,
  payment,
  onClose,
}: {
  accountId: string;
  payment: AccountPayment;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [reason, setReason] = useState("");
  const dismiss = useMutation({
    mutationFn: () => dismissAccountPayment(accountId, payment.event_id ?? "", reason.trim()),
    onSuccess: () => {
      toast.success("Dismissed.");
      onClose();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidateAfterPaymentChange(client),
  });
  return (
    <Shell
      title={`Dismiss ${formatINR(payment.amount)}?`}
      description="For money that isn't a payment from this client, such as a refund or a transfer."
      onClose={onClose}
      onSubmit={() => (reason.trim() ? dismiss.mutate() : null)}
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
