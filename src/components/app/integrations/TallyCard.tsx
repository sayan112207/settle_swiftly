import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import {
  Approvals,
  ConnectionActions,
  Fact,
  integrationKey,
  Notice,
  ProviderCard,
  RecentRuns,
  SkippedRecords,
  useProviderMutation,
  when,
} from "@/components/app/integrations/shared";
import { QueryNotice } from "@/components/app/QueryNotice";
import { createPairingCode, getTallyStatus } from "@/lib/services/integrations";

const POLL_WHILE_PAIRING_MS = 3_000;
const DESCRIPTION = "Invoices and receipts come in from Tally; approved receipts go back.";

/** The pairing code with its countdown and the steps to use it. */
function PairingSteps({
  code,
  expiresAt,
  onNewCode,
}: {
  code: string;
  expiresAt: string;
  onNewCode: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;

  return (
    <div className="grid gap-6 sm:grid-cols-[1fr_auto] sm:items-center">
      <ol className="list-decimal space-y-2 pl-4 text-body text-fg">
        <li>On the PC that runs TallyPrime, open the Settle Swiftly connector.</li>
        <li>In Tally, open only the company you want to connect.</li>
        <li>Enter this code in the connector. This page updates by itself.</li>
      </ol>
      <div className="rounded-card bg-subtle px-8 py-5 text-center">
        {left > 0 ? (
          <>
            <p className="text-title font-bold tracking-widest text-fg tabular-nums">{code}</p>
            <p className="mt-1 text-prose text-fg-soft">Expires in {clock} · works once</p>
          </>
        ) : (
          <>
            <p className="text-body font-semibold text-fg">This code has expired</p>
            <AppButton variant="secondary" className="mt-3" onClick={onNewCode}>
              Get a new code
            </AppButton>
          </>
        )}
      </div>
    </div>
  );
}

/** TallyPrime: paired through a connector on the customer's PC. */
export function TallyCard({ canEdit }: { canEdit: boolean }) {
  const [pairing, setPairing] = useState<{ code: string; expires_at: string } | null>(null);
  const status = useQuery({
    queryKey: integrationKey("tally"),
    queryFn: getTallyStatus,
    refetchInterval: (query) =>
      pairing && !query.state.data?.connection ? POLL_WHILE_PAIRING_MS : false,
  });
  const newCode = useProviderMutation("tally", createPairingCode, setPairing);
  const connection = status.data?.connection;

  useEffect(() => {
    if (connection) setPairing(null);
  }, [connection]);

  if (status.isError) {
    return (
      <QueryNotice
        error={status.error}
        fallback="Couldn't load Tally."
        onRetry={() => status.refetch()}
      />
    );
  }

  if (!connection) {
    return (
      <ProviderCard
        name="TallyPrime"
        description={DESCRIPTION}
        status={
          status.isPending ? "Checking…" : pairing ? "Waiting for connector" : "Not connected"
        }
        tone={pairing ? "warn" : "idle"}
        action={
          canEdit && !pairing && !status.isPending ? (
            <AppButton loading={newCode.isPending} onClick={() => newCode.mutate(undefined)}>
              Connect Tally
            </AppButton>
          ) : null
        }
      >
        {pairing ? (
          <PairingSteps
            code={pairing.code}
            expiresAt={pairing.expires_at}
            onNewCode={() => newCode.mutate(undefined)}
          />
        ) : null}
      </ProviderCard>
    );
  }

  const problem = !connection.online
    ? "The connector is offline. Check that the PC is on and connected to the internet."
    : connection.tally_reachable === false
      ? "The connector can't reach Tally. Open TallyPrime on that PC."
      : connection.last_error;

  return (
    <ProviderCard
      name="TallyPrime"
      description={DESCRIPTION}
      status={!connection.online ? "Connector offline" : problem ? "Needs attention" : "Connected"}
      tone={problem ? "warn" : "ok"}
      action={canEdit ? <ConnectionActions provider="tally" name="Tally" /> : null}
    >
      {problem ? <Notice tone="warn">{problem}</Notice> : null}
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Fact label="Company" value={connection.tally_company_name ?? "Set at first sync"} />
        <Fact label="Computer" value={connection.machine_name ?? "—"} />
        <Fact label="Last synced" value={when(connection.last_synced_at)} />
        <Fact label="Connector version" value={connection.connector_version ?? "—"} />
      </dl>
      <Approvals provider="tally" name="Tally" canEdit={canEdit} />
      <SkippedRecords provider="tally" />
      <RecentRuns runs={status.data?.recent_runs ?? []} />
    </ProviderCard>
  );
}
