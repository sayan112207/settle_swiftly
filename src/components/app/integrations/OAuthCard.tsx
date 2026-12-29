import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { AppButton } from "@/components/app/AppButton";
import {
  Approvals,
  ConnectionActions,
  DepositAccount,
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
import {
  chooseZohoOrganization,
  getQuickBooksStatus,
  getZohoOrganizations,
  getZohoStatus,
  startOAuth,
} from "@/lib/services/integrations";

const NAMES = { zoho: "Zoho Books", quickbooks: "QuickBooks Online" } as const;

/** Zoho asks which Books organisation to sync when the login has several. */
function ChooseOrganization({ canEdit }: { canEdit: boolean }) {
  const organizations = useQuery({
    queryKey: [...integrationKey("zoho"), "organizations"],
    queryFn: getZohoOrganizations,
    enabled: canEdit,
    retry: false,
  });
  const choose = useProviderMutation("zoho", chooseZohoOrganization, () =>
    toast.success("Organisation chosen. Run a sync to import."),
  );
  return (
    <div>
      <h4 className="text-body font-semibold text-fg">Choose an organisation to sync</h4>
      {organizations.isError ? (
        <p className="mt-2 text-prose text-danger">{organizations.error.message}</p>
      ) : null}
      <ul className="mt-3 space-y-2">
        {organizations.data?.map((org) => (
          <li
            key={org.organization_id}
            className="flex items-center justify-between gap-4 rounded-lg border border-hairline px-4 py-3"
          >
            <span className="text-body font-semibold text-fg">
              {org.name} <span className="font-normal text-fg-soft">· {org.currency_code}</span>
            </span>
            <AppButton
              variant="secondary"
              loading={choose.isPending && choose.variables === org.organization_id}
              onClick={() => choose.mutate(org.organization_id)}
            >
              Use this
            </AppButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Zoho Books or QuickBooks: both connect with the provider's consent page. */
export function OAuthCard({
  provider,
  canEdit,
}: {
  provider: "zoho" | "quickbooks";
  canEdit: boolean;
}) {
  const name = NAMES[provider];
  const status = useQuery({
    queryKey: integrationKey(provider),
    queryFn: async () => {
      if (provider === "zoho") {
        const zoho = await getZohoStatus();
        const c = zoho.connection;
        return {
          runs: zoho.recent_runs,
          connection: c && {
            ...c,
            company: c.zoho_org_name,
            chooseOrg: c.needs_organization,
            sandbox: false,
          },
        };
      }
      const books = await getQuickBooksStatus();
      const c = books.connection;
      return {
        runs: books.recent_runs,
        connection: c && {
          ...c,
          company: c.company_name,
          chooseOrg: false,
          sandbox: c.environment === "sandbox",
        },
      };
    },
  });
  const connect = useProviderMutation(
    provider,
    () => startOAuth(provider),
    (url) => window.location.assign(url),
  );
  const description = `Invoices and customers come in from ${name}; approved payments go back.`;

  if (status.isError) {
    return (
      <QueryNotice
        error={status.error}
        fallback={`Couldn't load ${name}.`}
        onRetry={() => status.refetch()}
      />
    );
  }
  const connection = status.data?.connection;
  const reauth = /connected again/i.test(connection?.last_error ?? "");
  const connectButton = (label: string) =>
    canEdit ? (
      <AppButton loading={connect.isPending} onClick={() => connect.mutate(undefined)}>
        {label}
      </AppButton>
    ) : null;

  if (!connection) {
    return (
      <ProviderCard
        name={name}
        description={description}
        status={status.isPending ? "Checking…" : "Not connected"}
        tone="idle"
        action={status.isPending ? null : connectButton(`Connect ${name}`)}
      />
    );
  }

  return (
    <ProviderCard
      name={name}
      description={description}
      status={
        reauth
          ? "Reconnect needed"
          : connection.chooseOrg
            ? "Almost there"
            : connection.last_error
              ? "Sync failing"
              : "Connected"
      }
      tone={reauth ? "danger" : connection.chooseOrg || connection.last_error ? "warn" : "ok"}
      action={
        reauth ? (
          connectButton("Reconnect")
        ) : canEdit && !connection.chooseOrg ? (
          <ConnectionActions provider={provider} name={name} />
        ) : null
      }
    >
      {connection.last_error ? (
        <Notice tone={reauth ? "danger" : "warn"}>{connection.last_error}</Notice>
      ) : null}
      {connection.chooseOrg ? (
        <ChooseOrganization canEdit={canEdit} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Fact label="Company" value={connection.company ?? "—"} />
            <Fact label="Currency" value={connection.base_currency ?? "—"} />
            <Fact label="Last synced" value={when(connection.last_synced_at)} />
            <Fact label="API calls today" value={String(connection.api_calls_today)} />
          </dl>
          {connection.sandbox ? (
            <Notice tone="warn">This is a QuickBooks sandbox company.</Notice>
          ) : null}
          {canEdit ? (
            <DepositAccount provider={provider} name={name} value={connection.deposit_account_id} />
          ) : null}
          <Approvals provider={provider} name={name} canEdit={canEdit} />
          <SkippedRecords provider={provider} />
          <RecentRuns runs={status.data?.runs ?? []} />
        </>
      )}
    </ProviderCard>
  );
}
