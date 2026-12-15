/**
 * The Zoho Books integration's server side: connecting with OAuth, reporting
 * state to Settings, and running sync passes against Zoho's API.
 *
 * Two kinds of caller:
 * - Signed-in users, through `/api/v1/integrations/zoho/*`. These use the
 *   caller-bound client; the database functions check the role.
 * - The cron job, through `/api/v1/internal/zoho/sync`. That path uses the
 *   service-role client and the functions granted only to it.
 *
 * Tokens are decrypted only here, only for the call that needs them.
 */

import {
  getZohoClientId,
  getZohoClientSecret,
  getZohoRedirectUri,
  getZohoTokenKey,
} from "@/lib/env.server";
import { ApiError, type Caller, validationError } from "@/lib/services/api.server";
import { todayInTimezone } from "@/lib/services/dashboard-rules";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Json } from "@/lib/supabase/types.gen";
import { sha256Hex } from "@/lib/tally/secrets";
import {
  zohoBatchResultSchema,
  zohoBatchSchema,
  type ZohoBatch,
  type ZohoBatchResult,
  type ZohoSkip,
} from "@/lib/zoho/batch";
import { ZohoApiError, ZohoClient } from "@/lib/zoho/client";
import {
  booksApiBase,
  dataCenterFromRedirect,
  isZohoDataCenter,
  type ZohoDataCenter,
} from "@/lib/zoho/datacenters";
import {
  mapBankAccounts,
  mapOrganizations,
  type ZohoBankAccount,
  type ZohoOrganization,
} from "@/lib/zoho/map";
import {
  authorizeUrl,
  exchangeCode,
  refreshAccessToken,
  revokeToken,
  ZohoAuthError,
} from "@/lib/zoho/oauth";
import { pullZoho, reconcileZoho, type ZohoCursor, type ZohoCursors } from "@/lib/zoho/sync";
import { decryptToken, encryptToken } from "@/lib/zoho/tokens";
import { pushPayment, type PendingZohoWrite } from "@/lib/zoho/writes";
import { z } from "zod";

/** OAuth states last ten minutes, like Zoho's own authorisation codes (two). */
const STATE_TTL_MS = 10 * 60 * 1000;

/** Refresh the access token when it has less than this left. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

/** At most this many payments are posted per pass. */
const WRITES_PER_PASS = 20;

/** The weekly reconcile. */
const RECONCILE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a pass may hold the connection's lease. */
const LEASE_SECONDS = 600;

/** Where the browser lands after Zoho's consent page. */
const SETTINGS_PATH = "/app/settings";

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type ZohoStatus = {
  connection: {
    id: string;
    data_center: string;
    zoho_org_id: string | null;
    zoho_org_name: string | null;
    base_currency: string | null;
    deposit_account_id: string | null;
    api_calls_today: number;
    last_synced_at: string | null;
    last_error: string | null;
    needs_organization: boolean;
  } | null;
  pending_approvals: number;
  recent_runs: {
    kind: string;
    started_at: string;
    finished_at: string | null;
    api_calls: number;
    counts: Json;
    error: string | null;
  }[];
};

/** The org's live connection, writes waiting for approval, and the last few runs. */
export async function getZohoStatus(caller: Caller): Promise<ZohoStatus> {
  const { data: connection, error } = await caller.supabase
    .from("zoho_connections")
    .select(
      "id, data_center, zoho_org_id, zoho_org_name, base_currency, deposit_account_id, api_calls_today, api_calls_day, last_synced_at, last_error",
    )
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!connection) return { connection: null, pending_approvals: 0, recent_runs: [] };

  const [{ data: runs, error: runsError }, { count, error: countError }] = await Promise.all([
    caller.supabase
      .from("zoho_sync_runs")
      .select("kind, started_at, finished_at, api_calls, counts, error")
      .eq("connection_id", connection.id)
      .order("started_at", { ascending: false })
      .limit(5),
    caller.supabase
      .from("zoho_writes")
      .select("id", { count: "exact", head: true })
      .eq("org_id", caller.orgId)
      .eq("status", "awaiting_approval"),
  ]);
  if (runsError) throw runsError;
  if (countError) throw countError;

  const { api_calls_day, ...rest } = connection;
  const today = todayInTimezone(caller.timezone);
  return {
    connection: {
      ...rest,
      api_calls_today: api_calls_day === today ? connection.api_calls_today : 0,
      needs_organization: connection.zoho_org_id === null,
    },
    pending_approvals: count ?? 0,
    recent_runs: runs ?? [],
  };
}

/** Owners and admins only, for steps the database can't check itself. */
async function requireAdmin(caller: Caller, action: string): Promise<void> {
  const { data: member, error } = await caller.supabase
    .from("org_members")
    .select("role")
    .eq("org_id", caller.orgId)
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (error) throw error;
  if (member?.role !== "owner" && member?.role !== "admin") {
    throw new ApiError(403, "forbidden", `Only workspace admins can ${action}.`);
  }
}

/** 32 random bytes, base64url: the OAuth state. */
function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Starts a connect: stores the state and returns Zoho's consent URL. */
export async function startConnect(caller: Caller): Promise<{ authorize_url: string }> {
  const state = randomState();
  const { error } = await caller.supabase.rpc("zoho_begin_connect", {
    p_org: caller.orgId,
    p_state_hash: await sha256Hex(state),
    p_expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  if (error) {
    if (error.message.includes("forbidden")) {
      throw new ApiError(403, "forbidden", "Only workspace admins can connect Zoho Books.");
    }
    throw error;
  }
  return {
    authorize_url: authorizeUrl({
      clientId: getZohoClientId(),
      redirectUri: getZohoRedirectUri(),
      state,
    }),
  };
}

/** A Settings URL carrying the outcome of a connect, for the callback's redirect. */
export function zohoSettingsUrl(outcome: string): string {
  return `${SETTINGS_PATH}?integration=zoho&result=${encodeURIComponent(outcome)}`;
}

/**
 * Zoho's redirect back to us. Checks the state (single use, ten minutes, and
 * started by this same signed-in user), exchanges the code at the user's own
 * data centre, stores the tokens encrypted, and picks the Books organisation
 * when there is only one. Returns where to send the browser.
 */
export async function finishConnect(caller: Caller, url: URL): Promise<string> {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") === "access_denied") return zohoSettingsUrl("denied");
  if (!state || !code) return zohoSettingsUrl("invalid");

  const stateHash = await sha256Hex(state);
  const db = getAdminSupabase();
  const { data: pending, error } = await db
    .from("zoho_oauth_states")
    .select("org_id, created_by")
    .eq("state_hash", stateHash)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  // Same person who pressed Connect, in the same workspace: stops a link
  // someone else started from attaching their Zoho to this account.
  if (!pending || pending.created_by !== caller.userId || pending.org_id !== caller.orgId) {
    return zohoSettingsUrl("expired");
  }
  // They may have lost admin since pressing Connect; the database checks again
  // when it uses the state.
  const { data: member, error: memberError } = await db
    .from("org_members")
    .select("role")
    .eq("org_id", pending.org_id)
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (member?.role !== "owner" && member?.role !== "admin") return zohoSettingsUrl("forbidden");

  const dc = dataCenterFromRedirect(
    url.searchParams.get("location"),
    url.searchParams.get("accounts-server"),
  );
  if (!dc) return zohoSettingsUrl("unsupported_region");

  let tokens;
  try {
    tokens = await exchangeCode(fetch, dc, {
      code,
      clientId: getZohoClientId(),
      clientSecret: getZohoClientSecret(),
      redirectUri: getZohoRedirectUri(),
    });
  } catch (failure) {
    if (failure instanceof ZohoAuthError) return zohoSettingsUrl(failure.code);
    throw failure;
  }

  const key = getZohoTokenKey();
  const { data: finished, error: finishError } = await db.rpc("zoho_finish_connect", {
    p_state_hash: stateHash,
    p_data_center: dc,
    p_refresh_enc: await encryptToken(tokens.refreshToken, pending.org_id, key),
    p_access_enc: await encryptToken(tokens.accessToken, pending.org_id, key),
    p_access_expires_at: tokens.expiresAt.toISOString(),
    p_scopes: tokens.scope,
  });
  if (finishError) {
    if (finishError.message.includes("state_invalid")) return zohoSettingsUrl("expired");
    if (finishError.message.includes("forbidden")) return zohoSettingsUrl("forbidden");
    throw finishError;
  }
  const connectionId = finished?.[0]?.connection_id;
  if (!connectionId) return zohoSettingsUrl("invalid");

  const client = new ZohoClient({
    fetch,
    apiBase: booksApiBase(dc),
    getAccessToken: async () => tokens.accessToken,
  });
  // The connection is saved by now: if the lookup fails, the choice is made
  // in Settings instead of failing the whole connect.
  let organizations;
  try {
    organizations = mapOrganizations(await client.get("/organizations"));
  } catch (failure) {
    console.error("[zoho] organisation lookup after connect", failure);
    return zohoSettingsUrl("choose_organization");
  }
  if (organizations.length === 0) return zohoSettingsUrl("no_books_organization");
  const only = organizations.length === 1 ? organizations[0] : undefined;
  if (only) {
    await setOrganizationFor(connectionId, only);
    return zohoSettingsUrl("connected");
  }
  return zohoSettingsUrl("choose_organization");
}

/** The org's live connection, for the service's own use (tokens included). */
async function liveConnection(orgId: string) {
  const { data, error } = await getAdminSupabase()
    .from("zoho_connections")
    .select(
      "id, org_id, data_center, refresh_token_enc, access_token_enc, access_expires_at, zoho_org_id, deposit_account_id",
    )
    .eq("org_id", orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(409, "not_connected", "Connect Zoho Books first.");
  return data;
}

type ConnectionTokens = Awaited<ReturnType<typeof liveConnection>>;

/**
 * A client for one connection, with token refresh and caching wired in.
 * `withOrganization: false` is for /organizations, which takes none.
 */
function clientFor(
  connection: ConnectionTokens,
  options: { withOrganization?: boolean } = {},
): ZohoClient {
  if (!isZohoDataCenter(connection.data_center)) {
    throw new ApiError(500, "bad_data_center", "The Zoho connection has an unknown data centre.");
  }
  const dc: ZohoDataCenter = connection.data_center;
  const key = getZohoTokenKey();
  let cached: { token: string; expiresAt: number } | null = null;

  const getAccessToken = async (force: boolean): Promise<string> => {
    if (!force && cached && cached.expiresAt - Date.now() > TOKEN_MARGIN_MS) return cached.token;
    if (!force && !cached && connection.access_token_enc && connection.access_expires_at) {
      const expiresAt = Date.parse(connection.access_expires_at);
      if (expiresAt - Date.now() > TOKEN_MARGIN_MS) {
        cached = {
          token: await decryptToken(connection.access_token_enc, connection.org_id, key),
          expiresAt,
        };
        return cached.token;
      }
    }
    const refreshToken = await decryptToken(connection.refresh_token_enc, connection.org_id, key);
    const fresh = await refreshAccessToken(fetch, dc, {
      refreshToken,
      clientId: getZohoClientId(),
      clientSecret: getZohoClientSecret(),
    });
    cached = { token: fresh.accessToken, expiresAt: fresh.expiresAt.getTime() };
    const { error } = await getAdminSupabase().rpc("zoho_store_access_token", {
      p_connection: connection.id,
      p_access_enc: await encryptToken(fresh.accessToken, connection.org_id, key),
      p_expires_at: fresh.expiresAt.toISOString(),
    });
    if (error) throw error;
    return fresh.accessToken;
  };

  const organizationId =
    options.withOrganization === false ? undefined : (connection.zoho_org_id ?? undefined);
  return new ZohoClient({
    fetch,
    apiBase: booksApiBase(dc),
    getAccessToken,
    ...(organizationId ? { organizationId } : {}),
  });
}

/** Stores the chosen organisation and its base currency. */
async function setOrganizationFor(connectionId: string, org: ZohoOrganization): Promise<void> {
  const { error } = await getAdminSupabase().rpc("zoho_set_organization", {
    p_connection: connectionId,
    p_zoho_org_id: org.organization_id,
    p_name: org.name,
    p_currency: org.currency_code,
  });
  if (error) {
    if (error.message.includes("organization_locked")) {
      throw new ApiError(
        409,
        "organization_locked",
        "To switch organisations, disconnect and connect again.",
      );
    }
    throw error;
  }
}

/** The Books organisations this login can see, for the "choose one" step. */
export async function listOrganizations(caller: Caller): Promise<ZohoOrganization[]> {
  await requireAdmin(caller, "connect Zoho Books");
  const connection = await liveConnection(caller.orgId);
  return mapOrganizations(
    await clientFor(connection, { withOrganization: false }).get("/organizations"),
  );
}

/** Picks the Books organisation to sync, from those the login can see. */
export async function chooseOrganization(caller: Caller, body: unknown): Promise<ZohoOrganization> {
  const parsed = z.object({ organization_id: z.string().regex(/^\d{1,30}$/) }).safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const organizations = await listOrganizations(caller);
  const chosen = organizations.find((o) => o.organization_id === parsed.data.organization_id);
  if (!chosen)
    throw new ApiError(404, "not_found", "That organisation isn't in this Zoho account.");
  const connection = await liveConnection(caller.orgId);
  await setOrganizationFor(connection.id, chosen);
  return chosen;
}

/** Active bank and cash accounts in Zoho, for "deposit payments to". */
export async function listDepositAccounts(caller: Caller): Promise<ZohoBankAccount[]> {
  await requireAdmin(caller, "change Zoho Books settings");
  const connection = await liveConnection(caller.orgId);
  if (!connection.zoho_org_id)
    throw new ApiError(409, "choose_organization", "Choose a Zoho Books organisation first.");
  const client = clientFor(connection);
  const accounts: ZohoBankAccount[] = [];
  for (let page = 1; page <= BANK_ACCOUNT_PAGES; page += 1) {
    const { items, hasMore } = await client.page(
      "/bankaccounts",
      "bankaccounts",
      { filter_by: "Status.Active" },
      page,
    );
    accounts.push(...mapBankAccounts({ bankaccounts: items }));
    if (!hasMore) break;
  }
  return accounts;
}

/** Pages of bank accounts read for the deposit choice: 2,000 accounts, far more than any org has. */
const BANK_ACCOUNT_PAGES = 10;

/** Sets the Zoho account payments are deposited to (or clears it). */
export async function setDepositAccount(caller: Caller, body: unknown): Promise<void> {
  const parsed = z
    .object({
      account_id: z
        .string()
        .regex(/^\d{1,30}$/)
        .nullable(),
    })
    .safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  if (parsed.data.account_id) {
    const accounts = await listDepositAccounts(caller);
    if (!accounts.some((a) => a.account_id === parsed.data.account_id)) {
      throw new ApiError(
        404,
        "not_found",
        "That account isn't an active bank or cash account in Zoho.",
      );
    }
  }
  const { error } = await caller.supabase.rpc("zoho_set_deposit_account", {
    p_org: caller.orgId,
    p_account_id: parsed.data.account_id ?? "",
  });
  if (error) {
    if (error.message.includes("forbidden"))
      throw new ApiError(403, "forbidden", "Only workspace admins can do that.");
    throw error;
  }
}

/** Disconnects: revokes the refresh token at Zoho (best effort), then here. */
export async function disconnectZoho(caller: Caller): Promise<void> {
  await requireAdmin(caller, "disconnect Zoho Books");
  const { data: connection } = await getAdminSupabase()
    .from("zoho_connections")
    .select("org_id, data_center, refresh_token_enc")
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (connection && isZohoDataCenter(connection.data_center)) {
    try {
      const token = await decryptToken(
        connection.refresh_token_enc,
        connection.org_id,
        getZohoTokenKey(),
      );
      await revokeToken(fetch, connection.data_center, token);
    } catch {
      // A token we can't read or revoke is still made useless below.
    }
  }
  const { error } = await caller.supabase.rpc("zoho_disconnect", { p_org: caller.orgId });
  if (error) throw error;
}

/** "Sync now" from Settings: owners and admins only. */
export async function syncNow(caller: Caller): Promise<ZohoSyncOutcome> {
  await requireAdmin(caller, "sync Zoho Books");
  const connection = await liveConnection(caller.orgId);
  if (!connection.zoho_org_id)
    throw new ApiError(409, "choose_organization", "Choose a Zoho Books organisation first.");
  return syncConnection(connection.id);
}

const queuePaymentSchema = z.object({
  payment_id: z.string().uuid(),
  payment_mode: z.enum([
    "cash",
    "check",
    "banktransfer",
    "bankremittance",
    "creditcard",
    "autotransaction",
    "others",
  ]),
});

/** Database refusals from `zoho_queue_payment`, in words. */
const QUEUE_PAYMENT_ERRORS: Record<string, [number, string]> = {
  forbidden: [404, "Payment not found."],
  payment_already_in_zoho: [409, "This payment came from Zoho Books, so it's already there."],
  payment_mode_invalid: [422, "Choose how the payment was made."],
  zoho_not_connected: [409, "Connect Zoho Books first."],
  invoice_not_from_zoho: [
    409,
    "Only payments on invoices that came from Zoho Books can be posted there.",
  ],
  invoice_void: [409, "This invoice is void."],
  currency_not_supported: [
    409,
    "Only payments in the organisation's base currency can be posted to Zoho Books.",
  ],
  write_exists: [409, "This payment is already waiting to go to Zoho Books."],
};

/** Asks for a payment to be posted to Zoho; an owner or admin approves it. */
export async function queuePayment(caller: Caller, body: unknown): Promise<{ id: string }> {
  const parsed = queuePaymentSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { data, error } = await caller.supabase.rpc("zoho_queue_payment", {
    p_payment: parsed.data.payment_id,
    p_payment_mode: parsed.data.payment_mode,
  });
  if (error) {
    const known = Object.entries(QUEUE_PAYMENT_ERRORS).find(([code]) =>
      error.message.includes(code),
    );
    if (known) throw new ApiError(known[1][0], known[0], known[1][1]);
    throw error;
  }
  return { id: data };
}

/** Approves a write-back. Owners and admins only; the database checks. */
export async function approveWrite(caller: Caller, writeId: string): Promise<void> {
  if (!z.string().uuid().safeParse(writeId).success)
    throw new ApiError(404, "not_found", "Not found.");
  const { error } = await caller.supabase.rpc("zoho_approve_write", { p_write: writeId });
  if (!error) return;
  if (error.message.includes("forbidden")) {
    throw new ApiError(
      403,
      "forbidden",
      "Only workspace admins can approve posting to Zoho Books.",
    );
  }
  if (error.message.includes("write_not_awaiting_approval")) {
    throw new ApiError(
      409,
      "not_awaiting_approval",
      "This has already been approved or cancelled.",
    );
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Sync passes (cron and "Sync now")
// ---------------------------------------------------------------------------

export type ZohoSyncOutcome = {
  connection_id: string;
  kind: "backfill" | "incremental" | "skipped";
  batches: number;
  api_calls: number;
  writes_confirmed: number;
  counts: Partial<Record<Exclude<keyof ZohoBatchResult, "skipped">, number>>;
  skipped: ZohoSkip[];
  /** The pass stopped early to stay within Zoho's limits; the next one continues. */
  paused: string | null;
  error: string | null;
};

/** A pass that has done nothing yet. */
function emptyOutcome(connectionId: string): ZohoSyncOutcome {
  return {
    connection_id: connectionId,
    kind: "incremental",
    batches: 0,
    api_calls: 0,
    writes_confirmed: 0,
    counts: {},
    skipped: [],
    paused: null,
    error: null,
  };
}

/** One pass for every connection with an organisation chosen. */
export async function syncAllConnections(): Promise<ZohoSyncOutcome[]> {
  const { data, error } = await getAdminSupabase()
    .from("zoho_connections")
    .select("id")
    .is("revoked_at", null)
    .not("zoho_org_id", "is", null);
  if (error) throw error;
  const outcomes: ZohoSyncOutcome[] = [];
  // One at a time: passes share nothing, but a slow org shouldn't stack up
  // concurrent calls from our side.
  for (const row of data ?? []) {
    // One connection's failure (a lock or read error) doesn't stop the rest.
    try {
      outcomes.push(await syncConnection(row.id));
    } catch (failure) {
      outcomes.push({ ...emptyOutcome(row.id), kind: "skipped", error: errorMessage(failure) });
    }
  }
  return outcomes;
}

/** One sync pass for one connection: writes first, then pull, then (weekly) reconcile. */
export async function syncConnection(connectionId: string): Promise<ZohoSyncOutcome> {
  const db = getAdminSupabase();
  const outcome = emptyOutcome(connectionId);

  const { data: locked, error: lockError } = await db.rpc("zoho_try_lock", {
    p_connection: connectionId,
    p_seconds: LEASE_SECONDS,
  });
  if (lockError) throw lockError;
  if (!locked) return { ...outcome, kind: "skipped", paused: "Another sync is running." };

  // From here the lease is held: every path, a throw included, releases it.
  let runId: string | null = null;
  let reconcileComplete = false;
  let calls = 0;
  try {
    const { data: row, error } = await db
      .from("zoho_connections")
      .select(
        "id, org_id, data_center, refresh_token_enc, access_token_enc, access_expires_at, zoho_org_id, deposit_account_id, orgs(timezone)",
      )
      .eq("id", connectionId)
      .maybeSingle();
    if (error) throw error;
    if (!row || !row.zoho_org_id) {
      outcome.kind = "skipped";
      outcome.error = "Choose a Zoho Books organisation.";
      return outcome;
    }

    const timezone =
      (row.orgs as unknown as { timezone: string } | null)?.timezone ?? "Asia/Kolkata";
    const today = todayInTimezone(timezone);
    const client = clientFor(row);

    try {
      outcome.writes_confirmed = await pushApprovedWrites(
        row.org_id,
        client,
        row.deposit_account_id,
      );

      const cursors = await readCursors(connectionId);
      const backfilling =
        cursors.contacts.modified_since === null ||
        cursors.contacts.backfill !== null ||
        cursors.invoices.modified_since === null ||
        cursors.invoices.backfill !== null;
      outcome.kind = backfilling ? "backfill" : "incremental";
      runId = await startRun(row.org_id, connectionId, outcome.kind);

      for await (const batch of pullZoho(client, { cursors, today, startedAt: new Date() })) {
        await applyBatch(connectionId, batch, outcome);
      }

      if (!backfilling && (await reconcileDue(connectionId))) {
        await finishRun(runId, outcome, client.calls, false);
        runId = null;
        runId = await startRun(row.org_id, connectionId, "reconcile");
        const reconcile = reconcileZoho(client, { known: await knownInvoiceRefs(row.org_id) });
        for (let step = await reconcile.next(); ; step = await reconcile.next()) {
          if (step.done) {
            if (step.value.complete) {
              reconcileComplete = true;
            } else {
              outcome.skipped.push({
                kind: "reconcile",
                ref: null,
                reason: "Couldn't check every invoice for deletions in this pass; skipped.",
              });
            }
            break;
          }
          await applyBatch(connectionId, step.value, outcome);
        }
      }
    } catch (failure) {
      if (
        failure instanceof ZohoApiError &&
        (failure.kind === "budget" || failure.kind === "daily_limit")
      ) {
        outcome.paused = failure.message;
      } else if (failure instanceof ZohoAuthError && failure.code === "reauth_required") {
        outcome.error = "Zoho Books needs to be connected again.";
      } else {
        outcome.error = errorMessage(failure);
      }
    } finally {
      calls = client.calls;
      outcome.api_calls = calls;
    }
  } finally {
    // Close the run, then release the lease even if closing failed; a cleanup
    // failure is reported rather than hidden behind a clean outcome.
    try {
      if (runId) {
        await finishRun(
          runId,
          outcome,
          calls,
          reconcileComplete && !outcome.error && !outcome.paused,
        );
      }
    } catch (failure) {
      outcome.error ??= `Couldn't record the sync: ${errorMessage(failure)}`;
    } finally {
      const { error: unlockError } = await db.rpc("zoho_unlock", {
        p_connection: connectionId,
        p_api_calls: calls,
        p_error: outcome.error ?? "",
      });
      if (unlockError) {
        outcome.error ??= `Couldn't release the sync lock: ${errorMessage(unlockError)}`;
      }
    }
  }
  return outcome;
}

/** A failure's message: Error, a Supabase error object, or a fallback. */
function errorMessage(failure: unknown): string {
  if (failure instanceof Error) return failure.message;
  if (
    failure &&
    typeof failure === "object" &&
    "message" in failure &&
    typeof failure.message === "string"
  ) {
    return failure.message;
  }
  return "Sync failed.";
}

/** Validates and applies one batch, adding its counts to the outcome. */
async function applyBatch(
  connectionId: string,
  batch: ZohoBatch,
  outcome: ZohoSyncOutcome,
): Promise<void> {
  const valid = zohoBatchSchema.parse(batch);
  const { data, error } = await getAdminSupabase().rpc("zoho_apply_batch", {
    p_connection: connectionId,
    p_batch: valid as unknown as Json,
  });
  if (error) throw error;
  const result = zohoBatchResultSchema.parse(data);
  outcome.batches += 1;
  for (const [name, value] of Object.entries(result)) {
    if (name === "skipped" || typeof value !== "number") continue;
    const key = name as keyof ZohoSyncOutcome["counts"];
    outcome.counts[key] = (outcome.counts[key] ?? 0) + value;
  }
  outcome.skipped.push(...result.skipped);
}

/** Posts this org's approved payments into Zoho, oldest approval first. */
async function pushApprovedWrites(
  orgId: string,
  client: ZohoClient,
  depositAccountId: string | null,
): Promise<number> {
  const db = getAdminSupabase();
  const { data: writes, error } = await db
    .from("zoho_writes")
    .select("id, reference, status, payload")
    .eq("org_id", orgId)
    .in("status", ["queued", "unknown"])
    .order("approved_at", { ascending: true })
    .limit(WRITES_PER_PASS);
  if (error) throw error;

  let confirmed = 0;
  for (const write of writes ?? []) {
    // Marked before the request: a pass that dies mid-request leaves it to be
    // looked up by reference, not posted blind.
    // Claimed only if it is still queued (or already in flight): a write that
    // disconnect cancelled since the read above is not sent.
    if (!(await setWriteStatus(write.id, "unknown", null, "Sending to Zoho Books."))) continue;
    const result = await pushPayment(client, write as PendingZohoWrite, depositAccountId);
    if (result.status === "confirmed") {
      confirmed += 1;
      await setWriteStatus(write.id, "confirmed", result.zohoPaymentId, null);
    } else {
      await setWriteStatus(write.id, result.status, null, result.error);
    }
    if (result.status === "queued") break; // Out of budget or rate-limited: stop.
  }
  return confirmed;
}

/** Records a write's progress. False when the write could not be claimed or updated. */
async function setWriteStatus(
  writeId: string,
  status: "confirmed" | "failed" | "unknown" | "queued",
  zohoPaymentId: string | null,
  message: string | null,
): Promise<boolean> {
  const { data, error } = await getAdminSupabase().rpc("zoho_set_write_status", {
    p_write: writeId,
    p_status: status,
    ...(zohoPaymentId ? { p_zoho_payment_id: zohoPaymentId } : {}),
    ...(message ? { p_error: message } : {}),
  });
  if (error) throw error;
  return data === true;
}

const backfillSchema = z.object({
  phase: z.string(),
  page: z.number().int().positive(),
  started: z.string(),
});

/** The connection's cursors; a missing row is a fresh start. */
async function readCursors(connectionId: string): Promise<ZohoCursors> {
  const { data, error } = await getAdminSupabase()
    .from("zoho_sync_cursors")
    .select("object_type, modified_since, backfill")
    .eq("connection_id", connectionId);
  if (error) throw error;
  const read = (type: "contacts" | "invoices"): ZohoCursor => {
    const row = data?.find((r) => r.object_type === type);
    const backfill = backfillSchema.safeParse(row?.backfill);
    return {
      modified_since: row?.modified_since ?? null,
      backfill: backfill.success ? backfill.data : null,
    };
  };
  return { contacts: read("contacts"), invoices: read("invoices") };
}

/** Starts a run record. */
async function startRun(orgId: string, connectionId: string, kind: string): Promise<string> {
  const { data, error } = await getAdminSupabase()
    .from("zoho_sync_runs")
    .insert({ org_id: orgId, connection_id: connectionId, kind })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

/**
 * Closes a run record with its counts. `complete` marks a reconcile that read
 * every invoice; only those put off the next one for a week.
 */
async function finishRun(
  runId: string,
  outcome: ZohoSyncOutcome,
  calls: number,
  complete: boolean,
): Promise<void> {
  const { error } = await getAdminSupabase()
    .from("zoho_sync_runs")
    .update({
      finished_at: new Date().toISOString(),
      api_calls: calls,
      counts: {
        ...outcome.counts,
        skipped: outcome.skipped.length,
        paused: outcome.paused,
        complete,
      } as unknown as Json,
      error: outcome.error,
    })
    .eq("id", runId);
  if (error) throw error;
}

/** True when the last complete reconcile is a week old, or there is none. */
async function reconcileDue(connectionId: string): Promise<boolean> {
  const { data, error } = await getAdminSupabase()
    .from("zoho_sync_runs")
    .select("started_at")
    .eq("connection_id", connectionId)
    .eq("kind", "reconcile")
    .not("finished_at", "is", null)
    .is("error", null)
    .eq("counts->>complete", "true")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return !data || Date.now() - Date.parse(data.started_at) > RECONCILE_EVERY_MS;
}

/** Every Zoho invoice id we hold that isn't void, a thousand rows at a time. */
async function knownInvoiceRefs(orgId: string): Promise<string[]> {
  const refs: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await getAdminSupabase()
      .from("invoices")
      .select("source_ref")
      .eq("org_id", orgId)
      .eq("source", "zoho")
      .neq("status", "void")
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    for (const row of data ?? []) if (row.source_ref) refs.push(row.source_ref);
    if (!data || data.length < 1000) return refs;
  }
}
