import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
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
import type { PaymentWriteView } from "@/lib/schemas/integrations";
import {
  getPaymentWrites,
  getQuickBooksStatus,
  getTallyStatus,
  getZohoStatus,
  sendPaymentToBooks,
  type Provider,
} from "@/lib/services/integrations";
import { bookState } from "@/lib/book-write-state";

const NAMES: Record<Provider, string> = {
  zoho: "Zoho Books",
  tally: "TallyPrime",
  quickbooks: "QuickBooks",
};

const ZOHO_MODES = [
  ["banktransfer", "Bank transfer"],
  ["cash", "Cash"],
  ["check", "Cheque"],
  ["creditcard", "Credit card"],
  ["others", "Other"],
] as const;

const STATUS_FETCH: Record<Provider, () => Promise<{ connection: unknown }>> = {
  zoho: getZohoStatus,
  tally: getTallyStatus,
  quickbooks: getQuickBooksStatus,
};

const writesKey = (provider: Provider) => ["integrations", provider, "payment-writes"] as const;

/** One connected system, with where each of these payments stands in it. */
export type BookLink = { provider: Provider; writes: Map<string, PaymentWriteView> };

/** The connected accounting systems and their write-back state for these payments. */
export function useBookLinks(paymentIds: string[]): BookLink[] {
  const one = (provider: Provider) => {
    /* eslint-disable react-hooks/rules-of-hooks -- called for a fixed list, in a fixed order */
    const status = useQuery({
      queryKey: ["integrations", provider, "connected"],
      queryFn: async () => (await STATUS_FETCH[provider]()).connection !== null,
      retry: false,
    });
    const writes = useQuery({
      queryKey: [...writesKey(provider), paymentIds],
      queryFn: () => getPaymentWrites(provider, paymentIds),
      enabled: status.data === true && paymentIds.length > 0,
      retry: false,
    });
    /* eslint-enable react-hooks/rules-of-hooks */
    return status.data && writes.data
      ? { provider, writes: new Map(writes.data.map((write) => [write.payment_id, write])) }
      : null;
  };
  return [one("zoho"), one("tally"), one("quickbooks")].filter((link) => link !== null);
}

const TONE = {
  ok: "bg-accent-tint text-accent",
  warn: "bg-warn-tint text-warn",
  danger: "bg-danger-tint text-danger",
  idle: "bg-alt text-fg-soft",
} as const;

/** The strip under a payment: send it to the books, or see where it got to. */
export function SendToBooks({ paymentId, link }: { paymentId: string; link: BookLink }) {
  const [open, setOpen] = useState(false);
  const write = link.writes.get(paymentId);
  const state = bookState(write?.status);
  const name = NAMES[link.provider];

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3">
      <div className="min-w-0">
        <span className={`rounded-pill px-2 py-0.5 text-prose font-semibold ${TONE[state.tone]}`}>
          {name}: {state.label}
        </span>
        {state.tone === "danger" && write?.last_error ? (
          <p className="mt-1 text-prose text-danger">{write.last_error}</p>
        ) : null}
        {write?.status === "awaiting_approval" ? (
          <p className="mt-1 text-prose text-fg-soft">
            An owner or admin approves it in{" "}
            <Link
              to="/app/settings"
              search={{ section: "integrations" }}
              className="font-semibold text-accent"
            >
              Settings
            </Link>
            .
          </p>
        ) : null}
      </div>
      {state.canSend ? (
        <AppButton variant="secondary" onClick={() => setOpen(true)}>
          {write ? "Send again" : "Send to books"}
        </AppButton>
      ) : null}
      {open ? (
        <SendDialog paymentId={paymentId} provider={link.provider} onClose={() => setOpen(false)} />
      ) : null}
    </div>
  );
}

function SendDialog({
  paymentId,
  provider,
  onClose,
}: {
  paymentId: string;
  provider: Provider;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [mode, setMode] = useState("banktransfer");
  const [ledger, setLedger] = useState("");
  const name = NAMES[provider];
  const send = useMutation({
    mutationFn: () =>
      sendPaymentToBooks(
        paymentId,
        provider === "zoho"
          ? { provider, payment_mode: mode }
          : provider === "tally"
            ? { provider, deposit_ledger: ledger.trim() }
            : { provider },
      ),
    onSuccess: () => {
      toast.success(`Queued for ${name}. It goes once an owner or admin approves it.`);
      void client.invalidateQueries({ queryKey: ["integrations", provider] });
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-w-md bg-card">
        <DialogHeader>
          <DialogTitle>Send to {name}</DialogTitle>
          <DialogDescription>
            This queues the payment. Nothing is written to your books until it is approved.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send.mutate();
          }}
          className="space-y-4"
        >
          {provider === "zoho" ? (
            <label className="block">
              <span className="text-body font-semibold text-fg">How was it paid?</span>
              <select
                className="field mt-1"
                value={mode}
                onChange={(event) => setMode(event.target.value)}
              >
                {ZOHO_MODES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {provider === "tally" ? (
            <label className="block">
              <span className="text-body font-semibold text-fg">Bank or cash ledger in Tally</span>
              <input
                className="field mt-1"
                value={ledger}
                required
                maxLength={200}
                placeholder="e.g. HDFC Current Account"
                onChange={(event) => setLedger(event.target.value)}
              />
              <span className="mt-1 block text-prose text-fg-soft">
                Type it exactly as it appears in Tally.
              </span>
            </label>
          ) : null}
          {send.isError ? (
            <p role="alert" className="text-prose font-semibold text-danger">
              {send.error.message}
            </p>
          ) : null}
          <DialogFooter>
            <AppButton variant="secondary" type="button" onClick={onClose}>
              Cancel
            </AppButton>
            <AppButton type="submit" loading={send.isPending}>
              Queue for approval
            </AppButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
