import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { AppButton } from "@/components/app/AppButton";
import { TypeToConfirmDialog } from "@/components/app/TypeToConfirmDialog";
import { formatINR, formatRelativeTimestamp, formatShortDate, formatTimeOfDay } from "@/lib/format";
import type { PendingWriteView, SkippedRecord, SyncRunView } from "@/lib/schemas/integrations";
import {
  approveProviderWrite,
  disconnectProvider,
  getDepositAccounts,
  getPendingWrites,
  setDepositAccount,
  syncProvider,
  type Provider,
} from "@/lib/services/integrations";
import { cn } from "@/lib/utils";

/** Query keys for one provider; invalidating the first refreshes all of them. */
export const integrationKey = (provider: Provider) => ["integrations", provider] as const;

type Tone = "ok" | "warn" | "danger" | "idle";

const TONES: Record<Tone, string> = {
  ok: "bg-accent-tint text-accent",
  warn: "bg-warn-tint text-warn",
  danger: "bg-danger-tint text-danger",
  idle: "bg-alt text-fg-soft",
};

/** The card for one accounting system: heading, state chip, action, then detail. */
export function ProviderCard({
  name,
  description,
  status,
  tone,
  action,
  children,
}: {
  name: string;
  description: string;
  status: string;
  tone: Tone;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label={name} className="rounded-card border border-hairline bg-card">
      <div className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex items-center gap-2">
            <h3 className="text-body font-semibold text-fg">{name}</h3>
            <span className={`rounded-pill px-2 py-0.5 text-prose font-semibold ${TONES[tone]}`}>
              {status}
            </span>
          </div>
          <p className="mt-1 text-prose text-fg-soft">{description}</p>
        </div>
        {action}
      </div>
      {children ? <div className="space-y-5 border-t border-hairline p-5">{children}</div> : null}
    </section>
  );
}

/** An inline notice inside a card. */
export function Notice({ tone, children }: { tone: "warn" | "danger"; children: ReactNode }) {
  return (
    <div role="alert" className={`rounded-lg px-4 py-3 text-prose font-semibold ${TONES[tone]}`}>
      {children}
    </div>
  );
}

/** A small label over a value. */
export function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-prose text-fg-muted">{label}</dt>
      <dd className="mt-0.5 text-body font-semibold text-fg">{value}</dd>
    </div>
  );
}

/** "4 minutes ago", or a dash before the first sync. */
export function when(iso: string | null): string {
  if (!iso) return "Not yet";
  const day = formatRelativeTimestamp(iso);
  return day === "today" ? `Today, ${formatTimeOfDay(iso)}` : day;
}

/** A mutation that refreshes the provider's data and toasts the API's own message. */
export function useProviderMutation<TVars, TResult>(
  provider: Provider,
  run: (vars: TVars) => Promise<TResult>,
  done?: (result: TResult) => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (result) => done?.(result),
    onError: (error) => toast.error(error.message),
    onSettled: () => client.invalidateQueries({ queryKey: integrationKey(provider) }),
  });
}

/** Kept outside `integrationKey` so a status refresh doesn't clear it. */
const skippedKey = (provider: Provider) => ["integrations-skipped", provider] as const;

/** What the last "Sync now" left out, so nobody assumes everything came in. */
export function SkippedRecords({ provider }: { provider: Provider }) {
  const { data } = useQuery<SkippedRecord[]>({
    queryKey: skippedKey(provider),
    queryFn: () => [],
    enabled: false,
  });
  if (!data?.length) return null;
  return (
    <div>
      <h4 className="text-body font-semibold text-fg">
        Not imported in the last sync ({data.length})
      </h4>
      <p className="mt-1 text-prose text-fg-soft">
        These records were skipped, so they are not being chased from this connection.
      </p>
      <ul className="mt-3 divide-y divide-hairline rounded-lg border border-warn-edge bg-warn-tint">
        {data.map((record) => (
          <li key={`${record.kind}-${record.ref}-${record.reason}`} className="px-4 py-3">
            <p className="text-body font-semibold text-fg">{record.ref ?? record.kind}</p>
            <p className="text-prose text-warn">{skipReason(record.reason)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Names the other system properly in the database's "already linked" reason. */
function skipReason(reason: string): string {
  return reason
    .replace("to zoho ", "to Zoho Books ")
    .replace("to tally ", "to TallyPrime ")
    .replace("to quickbooks ", "to QuickBooks ");
}

/** Sync now and Disconnect, the two actions every connected system has. */
export function ConnectionActions({ provider, name }: { provider: Provider; name: string }) {
  const [confirming, setConfirming] = useState(false);
  const client = useQueryClient();
  const sync = useProviderMutation(
    provider,
    () => syncProvider(provider),
    (outcome) => {
      client.setQueryData(skippedKey(provider), outcome.skipped ?? []);
      if (outcome.error) toast.error(outcome.error);
      else toast.success(outcome.paused ?? `${name} synced.`);
    },
  );
  const disconnect = useProviderMutation(
    provider,
    () => disconnectProvider(provider),
    () => {
      setConfirming(false);
      toast.success(`${name} disconnected.`);
    },
  );
  return (
    <div className="flex gap-2">
      <AppButton loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
        Sync now
      </AppButton>
      <AppButton variant="secondary" onClick={() => setConfirming(true)}>
        Disconnect
      </AppButton>
      <TypeToConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Disconnect ${name}?`}
        phrase="disconnect"
        confirmLabel="Disconnect"
        busy={disconnect.isPending}
        onConfirm={() => disconnect.mutate(undefined)}
      >
        <p>Syncing stops. Invoices and customers already imported stay in your workspace.</p>
        <p>Payments still waiting to be posted are cancelled.</p>
      </TypeToConfirmDialog>
    </div>
  );
}

/** "Deposit payments to" for the OAuth systems. Owners and admins only. */
export function DepositAccount({
  provider,
  name,
  value,
}: {
  provider: "zoho" | "quickbooks";
  name: string;
  value: string | null;
}) {
  const accounts = useQuery({
    queryKey: [...integrationKey(provider), "deposit-accounts"],
    queryFn: () => getDepositAccounts(provider),
    retry: false,
  });
  const save = useProviderMutation(
    provider,
    (id: string | null) => setDepositAccount(provider, id),
    () => toast.success("Deposit account saved."),
  );
  return (
    <label className="block max-w-sm">
      <span className="text-body font-semibold text-fg">Deposit payments to</span>
      <span className="mt-1 mb-2 block text-prose text-fg-soft">
        The {name} account used when a payment recorded here is posted.
      </span>
      <select
        className="field"
        value={value ?? ""}
        disabled={!accounts.data || save.isPending}
        onChange={(event) => save.mutate(event.target.value || null)}
      >
        <option value="">{accounts.isError ? "Couldn't load accounts" : `${name} default`}</option>
        {accounts.data?.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The amount in its own currency. */
function money(write: PendingWriteView): string {
  if (write.currency === "INR") return formatINR(write.amount);
  if (!write.amount) return "—";
  return `${write.currency} ${Number(write.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

/** Payments recorded here that are waiting to be posted back, with Approve. */
export function Approvals({
  provider,
  name,
  canEdit,
}: {
  provider: Provider;
  name: string;
  canEdit: boolean;
}) {
  const writes = useQuery({
    queryKey: [...integrationKey(provider), "writes"],
    queryFn: () => getPendingWrites(provider),
  });
  const approve = useProviderMutation(
    provider,
    (id: string) => approveProviderWrite(provider, id),
    () => toast.success(`Approved. It goes to ${name} on the next sync.`),
  );
  return (
    <div>
      <h4 className="text-body font-semibold text-fg">Payments to post to {name}</h4>
      <p className="mt-1 text-prose text-fg-soft">
        Nothing is written to your books until an owner or admin approves it.
      </p>
      {writes.isError ? (
        <p className="mt-3 text-prose text-danger">{writes.error.message}</p>
      ) : null}
      {writes.data?.length === 0 ? (
        <p className="mt-3 text-prose text-fg-muted">Nothing waiting for approval.</p>
      ) : null}
      {writes.data?.length ? (
        <ul className="mt-3 divide-y divide-hairline rounded-lg border border-hairline">
          {writes.data.map((write) => (
            <li key={write.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-body font-semibold text-fg">{write.account_name}</p>
                <p className="text-prose text-fg-soft">
                  {write.invoice_number}
                  {write.paid_on ? ` · paid ${formatShortDate(write.paid_on)}` : ""}
                </p>
                {write.status === "failed" ? (
                  <p className="text-prose text-danger">{write.last_error ?? "Posting failed."}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-4">
                <span className="text-body font-semibold tabular-nums text-fg">{money(write)}</span>
                {write.status === "awaiting_approval" && canEdit ? (
                  <AppButton
                    variant="secondary"
                    loading={approve.isPending && approve.variables === write.id}
                    onClick={() => approve.mutate(write.id)}
                  >
                    Approve
                  </AppButton>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** What a run changed, from its counts: "12 invoices, 3 customers". */
export function summariseRun(counts: unknown): string {
  if (!counts || typeof counts !== "object") return "No changes";
  const totals = new Map<string, number>();
  const nouns: Record<string, string> = {
    invoices: "invoice",
    contacts: "contact",
    accounts: "customer",
    payments: "payment",
  };
  for (const [key, value] of Object.entries(counts)) {
    const noun = nouns[key.split("_")[0] ?? ""];
    if (noun && typeof value === "number" && value > 0) {
      totals.set(noun, (totals.get(noun) ?? 0) + value);
    }
  }
  const parts = [...totals].map(([noun, n]) => `${n} ${noun}${n === 1 ? "" : "s"}`);
  return parts.join(", ") || "No changes";
}

const RUN_KINDS: Record<string, string> = {
  full: "First import",
  backfill: "First import",
  incremental: "Sync",
  reconcile: "Weekly check",
};

/** The last few sync passes. */
export function RecentRuns({ runs }: { runs: SyncRunView[] }) {
  if (runs.length === 0) return null;
  return (
    <div>
      <h4 className="text-body font-semibold text-fg">Recent activity</h4>
      <ul className="mt-2 divide-y divide-hairline">
        {runs.map((run) => (
          <li key={run.started_at + run.kind} className="flex justify-between gap-4 py-2">
            <span className="text-prose text-fg-soft">
              <span className="font-semibold text-fg">{RUN_KINDS[run.kind] ?? run.kind}</span>
              {" · "}
              {when(run.started_at)}
            </span>
            <span
              className={cn("text-right text-prose", run.error ? "text-danger" : "text-fg-soft")}
            >
              {run.error ?? (run.finished_at ? summariseRun(run.counts) : "Running…")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
