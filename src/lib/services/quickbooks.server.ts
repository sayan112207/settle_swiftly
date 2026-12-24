/**
 * The QuickBooks Online integration's server side: connecting with OAuth,
 * reporting state to Settings, and running sync passes against Intuit's API.
 *
 * Two kinds of caller:
 * - Signed-in users, through `/api/v1/integrations/quickbooks/*`. These use
 *   the caller-bound client; the database functions check the role.
 * - The cron job, through `/api/v1/internal/quickbooks/sync`. That path uses
 *   the service-role client and the functions granted only to it.
 *
 * Tokens are decrypted only here, only for the call that needs them. Intuit
 * may rotate the refresh token on any refresh, so a refresh stores the new
 * pair with compare-and-swap before the token is used (see clientFor).
 */

import {
  getQuickBooksClientId,
  getQuickBooksClientSecret,
  getQuickBooksEnvironment,
  getQuickBooksRedirectUri,
  getQuickBooksTokenKey,
} from "@/lib/env.server";
import {
  quickBooksBatchResultSchema,
  quickBooksBatchSchema,
  type QuickBooksBatch,
  type QuickBooksBatchResult,
  type QuickBooksSkip,
} from "@/lib/quickbooks/batch";
import { QuickBooksApiError, QuickBooksClient } from "@/lib/quickbooks/client";
import { parseEnvironment, QUICKBOOKS_API_HOSTS } from "@/lib/quickbooks/environments";
import {
  mapCompany,
  mapDepositAccounts,
  mapPaymentMethods,
  type QuickBooksCompany,
  type QuickBooksDepositAccount,
  type QuickBooksPaymentMethod,
} from "@/lib/quickbooks/map";
import {
  authorizeUrl,
  exchangeCode,
  QUICKBOOKS_SCOPES,
  QuickBooksAuthError,
  refreshTokens,
  revokeToken,
} from "@/lib/quickbooks/oauth";
import {
  pullQuickBooks,
  reconcileQuickBooks,
  type QuickBooksCursor,
  type QuickBooksCursors,
} from "@/lib/quickbooks/sync";
import { decryptToken, encryptToken } from "@/lib/quickbooks/tokens";
import { pushPayment, type PendingQuickBooksWrite } from "@/lib/quickbooks/writes";
import { ApiError, type Caller, validationError } from "@/lib/services/api.server";
import { todayInTimezone } from "@/lib/services/dashboard-rules";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Json } from "@/lib/supabase/types.gen";
import { sha256Hex } from "@/lib/tally/secrets";
import { z } from "zod";

/** OAuth states last ten minutes. */
const STATE_TTL_MS = 10 * 60 * 1000;

/** Refresh the access token when it has less than this left. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

/** At most this many payments are posted per pass. */
const WRITES_PER_PASS = 20;

/** The weekly reconcile. */
const RECONCILE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a pass may hold the connection's lease. */
const LEASE_SECONDS = 600;

/** Where the browser lands after Intuit's consent page. */
const SETTINGS_PATH = "/app/settings";

/** QuickBooks realm ids are digits. */
const REALM_ID = /^\d{1,30}$/;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type QuickBooksStatus = {
  connection: {
    id: string;
    environment: string;
    realm_id: string;
    company_name: string | null;
    base_currency: string | null;
    multicurrency: boolean | null;
    refresh_expires_at: string | null;
    deposit_account_id: string | null;
    api_calls_today: number;
    last_synced_at: string | null;
    last_error: string | null;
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
export async function getQuickBooksStatus(caller: Caller): Promise<QuickBooksStatus> {
  const { data: connection, error } = await caller.supabase
    .from("quickbooks_connections")
    .select(
      "id, environment, realm_id, company_name, base_currency, multicurrency, refresh_expires_at, deposit_account_id, api_calls_today, api_calls_day, last_synced_at, last_error",
    )
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!connection) return { connection: null, pending_approvals: 0, recent_runs: [] };

  const [{ data: runs, error: runsError }, { count, error: countError }] = await Promise.all([
    caller.supabase
      .from("quickbooks_sync_runs")
      .select("kind, started_at, finished_at, api_calls, counts, error")
      .eq("connection_id", connection.id)
      .order("started_at", { ascending: false })
      .limit(5),
    caller.supabase
      .from("quickbooks_writes")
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

/** Starts a connect: stores the state and returns Intuit's consent URL. */
export async function startConnect(caller: Caller): Promise<{ authorize_url: string }> {
  const state = randomState();
  const { error } = await caller.supabase.rpc("quickbooks_begin_connect", {
    p_org: caller.orgId,
    p_state_hash: await sha256Hex(state),
    p_expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  if (error) {
    if (error.message.includes("forbidden")) {
      throw new ApiError(403, "forbidden", "Only workspace admins can connect QuickBooks.");
    }
    throw error;
  }
  return {
    authorize_url: authorizeUrl({
      clientId: getQuickBooksClientId(),
      redirectUri: getQuickBooksRedirectUri(),
      state,
    }),
  };
}

/** A Settings URL carrying the outcome of a connect, for the callback's redirect. */
export function quickBooksSettingsUrl(outcome: string): string {
  return `${SETTINGS_PATH}?integration=quickbooks&result=${encodeURIComponent(outcome)}`;
}

/**
 * Intuit's redirect back to us. Checks the state (single use, ten minutes, and
 * started by this same signed-in user), exchanges the code, stores the tokens
 * encrypted with the company (realm) the owner chose on Intuit's page, then
 * reads the company's name and home currency. Returns where to send the browser.
 */
export async function finishConnect(caller: Caller, url: URL): Promise<string> {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const realmId = url.searchParams.get("realmId");
  if (url.searchParams.get("error") === "access_denied") return quickBooksSettingsUrl("denied");
  if (!state || !code || !realmId || !REALM_ID.test(realmId)) {
    return quickBooksSettingsUrl("invalid");
  }

  const stateHash = await sha256Hex(state);
  const db = getAdminSupabase();
  const { data: pending, error } = await db
    .from("quickbooks_oauth_states")
    .select("org_id, created_by")
    .eq("state_hash", stateHash)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  // Same person who pressed Connect, in the same workspace: stops a link
  // someone else started from attaching their QuickBooks to this account.
  if (!pending || pending.created_by !== caller.userId || pending.org_id !== caller.orgId) {
    return quickBooksSettingsUrl("expired");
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
  if (member?.role !== "owner" && member?.role !== "admin") {
    return quickBooksSettingsUrl("forbidden");
  }

  let tokens;
  try {
    tokens = await exchangeCode(fetch, {
      code,
      clientId: getQuickBooksClientId(),
      clientSecret: getQuickBooksClientSecret(),
      redirectUri: getQuickBooksRedirectUri(),
    });
  } catch (failure) {
    if (failure instanceof QuickBooksAuthError) return quickBooksSettingsUrl(failure.code);
    throw failure;
  }

  const key = getQuickBooksTokenKey();
  const environment = getQuickBooksEnvironment();
  const { data: finished, error: finishError } = await db.rpc("quickbooks_finish_connect", {
    p_state_hash: stateHash,
    p_environment: environment,
    p_realm_id: realmId,
    p_refresh_enc: await encryptToken(tokens.refreshToken, pending.org_id, key),
    p_refresh_expires_at: tokens.refreshExpiresAt?.toISOString() ?? null,
    p_access_enc: await encryptToken(tokens.accessToken, pending.org_id, key),
    p_access_expires_at: tokens.accessExpiresAt.toISOString(),
    p_scopes: QUICKBOOKS_SCOPES.join(" "),
  });
  if (finishError) {
    if (finishError.message.includes("state_invalid")) return quickBooksSettingsUrl("expired");
    if (finishError.message.includes("forbidden")) return quickBooksSettingsUrl("forbidden");
    if (finishError.message.includes("company_mismatch")) {
      // Not stored, so revoke what Intuit just gave us.
      await revokeToken(fetch, {
        token: tokens.refreshToken,
        clientId: getQuickBooksClientId(),
        clientSecret: getQuickBooksClientSecret(),
      });
      return quickBooksSettingsUrl("company_mismatch");
    }
    throw finishError;
  }
  const connectionId = finished?.[0]?.connection_id;
  if (!connectionId) return quickBooksSettingsUrl("invalid");

  // The connection is saved by now: if this read fails, the first sync pass
  // reads the company before anything else.
  try {
    const client = new QuickBooksClient({
      fetch,
      apiHost: QUICKBOOKS_API_HOSTS[environment],
      realmId,
      getAccessToken: async () => tokens.accessToken,
    });
    await setCompanyFor(connectionId, await readCompany(client, realmId));
  } catch (failure) {
    console.error("[quickbooks] company lookup after connect", failure);
  }
  return quickBooksSettingsUrl("connected");
}

/** Reads the company's name and home currency. */
async function readCompany(client: QuickBooksClient, realmId: string): Promise<QuickBooksCompany> {
  const companyReply = await client.get(`companyinfo/${encodeURIComponent(realmId)}`);
  const preferencesReply = await client.get("preferences");
  const company = mapCompany(companyReply, preferencesReply);
  if (!company) {
    throw new QuickBooksApiError("server", "QuickBooks sent no home currency for the company.");
  }
  return company;
}

/** Stores the company's name, home currency and multicurrency setting. */
async function setCompanyFor(connectionId: string, company: QuickBooksCompany): Promise<void> {
  const { error } = await getAdminSupabase().rpc("quickbooks_set_company", {
    p_connection: connectionId,
    p_name: company.name,
    p_currency: company.currency,
    p_multicurrency: company.multicurrency,
  });
  if (error) {
    if (error.message.includes("currency_locked")) {
      throw new ApiError(
        409,
        "currency_locked",
        "The QuickBooks company's home currency changed. Disconnect and connect again.",
      );
    }
    throw error;
  }
}

const CONNECTION_COLUMNS =
  "id, org_id, environment, realm_id, refresh_token_enc, access_token_enc, access_expires_at, base_currency, deposit_account_id";

/** The org's live connection, for the service's own use (tokens included). */
async function liveConnection(orgId: string) {
  const { data, error } = await getAdminSupabase()
    .from("quickbooks_connections")
    .select(CONNECTION_COLUMNS)
    .eq("org_id", orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(409, "not_connected", "Connect QuickBooks first.");
  return data;
}

type ConnectionTokens = Awaited<ReturnType<typeof liveConnection>>;

/**
 * A client for one connection, with token refresh and caching wired in.
 * Refuses a connection made in the other Intuit environment: these keys can't
 * reach it.
 */
function clientFor(connection: ConnectionTokens): QuickBooksClient {
  const environment = parseEnvironment(connection.environment);
  if (!environment || environment !== getQuickBooksEnvironment()) {
    throw new ApiError(
      409,
      "environment_mismatch",
      "This QuickBooks connection was made with other Intuit keys. Disconnect and connect again.",
    );
  }
  const key = getQuickBooksTokenKey();
  const db = getAdminSupabase();
  let cached: { token: string; expiresAt: number } | null = null;
  let refreshEnc = connection.refresh_token_enc;

  /** Uses a stored access token if it has time left. */
  const fromStored = async (enc: string | null, expires: string | null) => {
    if (!enc || !expires) return null;
    const expiresAt = Date.parse(expires);
    if (expiresAt - Date.now() <= TOKEN_MARGIN_MS) return null;
    cached = { token: await decryptToken(enc, connection.org_id, key), expiresAt };
    return cached.token;
  };

  const getAccessToken = async (force: boolean): Promise<string> => {
    if (!force && cached && cached.expiresAt - Date.now() > TOKEN_MARGIN_MS) return cached.token;
    if (!force && !cached) {
      const stored = await fromStored(connection.access_token_enc, connection.access_expires_at);
      if (stored) return stored;
    }
    const fresh = await refreshTokens(fetch, {
      refreshToken: await decryptToken(refreshEnc, connection.org_id, key),
      clientId: getQuickBooksClientId(),
      clientSecret: getQuickBooksClientSecret(),
    });
    const nextRefreshEnc = await encryptToken(fresh.refreshToken, connection.org_id, key);
    const { data: stored, error } = await db.rpc("quickbooks_store_tokens", {
      p_connection: connection.id,
      p_previous_refresh: refreshEnc,
      p_refresh_enc: nextRefreshEnc,
      p_refresh_expires_at: fresh.refreshExpiresAt?.toISOString() ?? null,
      p_access_enc: await encryptToken(fresh.accessToken, connection.org_id, key),
      p_access_expires_at: fresh.accessExpiresAt.toISOString(),
    });
    if (error) throw error;
    if (stored !== true) {
      // Another refresh stored its tokens first. Ours still work, but carry on
      // from what's stored so the next refresh uses the newest refresh token.
      const { data: latest, error: readError } = await db
        .from("quickbooks_connections")
        .select("refresh_token_enc")
        .eq("id", connection.id)
        .is("revoked_at", null)
        .maybeSingle();
      if (readError) throw readError;
      if (!latest) throw new ApiError(409, "not_connected", "QuickBooks was disconnected.");
      refreshEnc = latest.refresh_token_enc;
    } else {
      refreshEnc = nextRefreshEnc;
    }
    cached = { token: fresh.accessToken, expiresAt: fresh.accessExpiresAt.getTime() };
    return fresh.accessToken;
  };

  return new QuickBooksClient({
    fetch,
    apiHost: QUICKBOOKS_API_HOSTS[environment],
    realmId: connection.realm_id,
    getAccessToken,
  });
}

/** The home currency, read now if the connect step couldn't. */
async function homeCurrencyFor(
  connection: ConnectionTokens,
  client: QuickBooksClient,
): Promise<string> {
  if (connection.base_currency) return connection.base_currency;
  const company = await readCompany(client, connection.realm_id);
  await setCompanyFor(connection.id, company);
  return company.currency;
}

/** Bank accounts and Undeposited Funds, for "deposit payments to". */
export async function listDepositAccounts(caller: Caller): Promise<QuickBooksDepositAccount[]> {
  await requireAdmin(caller, "change QuickBooks settings");
  const connection = await liveConnection(caller.orgId);
  const client = clientFor(connection);
  const currency = await homeCurrencyFor(connection, client);
  const rows = await client.query(
    "SELECT * FROM Account WHERE AccountType IN ('Bank', 'Other Current Asset') MAXRESULTS 1000",
    "Account",
  );
  return mapDepositAccounts(rows, currency);
}

/** Sets the QuickBooks account payments are deposited to (or clears it). */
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
    if (!accounts.some((a) => a.id === parsed.data.account_id)) {
      throw new ApiError(
        404,
        "not_found",
        "That account isn't an active bank account or Undeposited Funds in QuickBooks.",
      );
    }
  }
  const { error } = await caller.supabase.rpc("quickbooks_set_deposit_account", {
    p_org: caller.orgId,
    p_account_id: parsed.data.account_id ?? "",
  });
  if (error) {
    if (error.message.includes("forbidden")) {
      throw new ApiError(403, "forbidden", "Only workspace admins can do that.");
    }
    throw error;
  }
}

/** Active payment methods in QuickBooks, for "how was it paid" on a write-back. */
export async function listPaymentMethods(caller: Caller): Promise<QuickBooksPaymentMethod[]> {
  const connection = await liveConnection(caller.orgId);
  const client = clientFor(connection);
  return mapPaymentMethods(
    await client.query("SELECT * FROM PaymentMethod MAXRESULTS 1000", "PaymentMethod"),
  );
}

/** Disconnects: revokes the refresh token at Intuit (best effort), then here. */
export async function disconnectQuickBooks(caller: Caller): Promise<void> {
  await requireAdmin(caller, "disconnect QuickBooks");
  const { data: connection } = await getAdminSupabase()
    .from("quickbooks_connections")
    .select("org_id, refresh_token_enc")
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (connection) {
    try {
      const token = await decryptToken(
        connection.refresh_token_enc,
        connection.org_id,
        getQuickBooksTokenKey(),
      );
      await revokeToken(fetch, {
        token,
        clientId: getQuickBooksClientId(),
        clientSecret: getQuickBooksClientSecret(),
      });
    } catch {
      // A token we can't read or revoke is still made useless below.
    }
  }
  const { error } = await caller.supabase.rpc("quickbooks_disconnect", { p_org: caller.orgId });
  if (error) throw error;
}

/** "Sync now" from Settings: owners and admins only. */
export async function syncNow(caller: Caller): Promise<QuickBooksSyncOutcome> {
  await requireAdmin(caller, "sync QuickBooks");
  const connection = await liveConnection(caller.orgId);
  return syncConnection(connection.id);
}

const queuePaymentSchema = z.object({
  payment_id: z.string().uuid(),
  // A QuickBooks PaymentMethod id, from /payment-methods; null leaves it blank.
  payment_method_id: z
    .string()
    .regex(/^\d{1,30}$/)
    .nullable()
    .optional(),
});

/** Database refusals from `quickbooks_queue_payment`, in words. */
const QUEUE_PAYMENT_ERRORS: Record<string, [number, string]> = {
  forbidden: [404, "Payment not found."],
  payment_already_in_quickbooks: [409, "This payment came from QuickBooks, so it's already there."],
  payment_method_invalid: [422, "Choose a payment method from QuickBooks."],
  quickbooks_not_connected: [409, "Connect QuickBooks first."],
  invoice_not_from_quickbooks: [
    409,
    "Only payments on invoices that came from QuickBooks can be posted there.",
  ],
  invoice_void: [409, "This invoice is void."],
  currency_not_supported: [
    409,
    "Only payments in the company's home currency can be posted to QuickBooks.",
  ],
  write_exists: [409, "This payment is already waiting to go to QuickBooks."],
};

/** Asks for a payment to be posted to QuickBooks; an owner or admin approves it. */
export async function queuePayment(caller: Caller, body: unknown): Promise<{ id: string }> {
  const parsed = queuePaymentSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const methodId = parsed.data.payment_method_id ?? null;
  if (methodId) {
    const methods = await listPaymentMethods(caller);
    if (!methods.some((m) => m.id === methodId)) {
      throw new ApiError(422, "payment_method_invalid", "Choose a payment method from QuickBooks.");
    }
  }
  const { data, error } = await caller.supabase.rpc("quickbooks_queue_payment", {
    p_payment: parsed.data.payment_id,
    p_payment_method_id: methodId ?? "",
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
  if (!z.string().uuid().safeParse(writeId).success) {
    throw new ApiError(404, "not_found", "Not found.");
  }
  const { error } = await caller.supabase.rpc("quickbooks_approve_write", { p_write: writeId });
  if (!error) return;
  if (error.message.includes("forbidden")) {
    throw new ApiError(
      403,
      "forbidden",
      "Only workspace admins can approve posting to QuickBooks.",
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

export type QuickBooksSyncOutcome = {
  connection_id: string;
  kind: "backfill" | "incremental" | "skipped";
  batches: number;
  api_calls: number;
  writes_confirmed: number;
  counts: Partial<Record<Exclude<keyof QuickBooksBatchResult, "skipped">, number>>;
  skipped: QuickBooksSkip[];
  /** The pass stopped early to stay within Intuit's limits; the next one continues. */
  paused: string | null;
  error: string | null;
};

/** A pass that has done nothing yet. */
function emptyOutcome(connectionId: string): QuickBooksSyncOutcome {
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

/** One pass for every live connection made with the configured keys. */
export async function syncAllConnections(): Promise<QuickBooksSyncOutcome[]> {
  const { data, error } = await getAdminSupabase()
    .from("quickbooks_connections")
    .select("id")
    .is("revoked_at", null)
    .eq("environment", getQuickBooksEnvironment());
  if (error) throw error;
  const outcomes: QuickBooksSyncOutcome[] = [];
  // One at a time: passes share nothing, but a slow company shouldn't stack up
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
export async function syncConnection(connectionId: string): Promise<QuickBooksSyncOutcome> {
  const db = getAdminSupabase();
  const outcome = emptyOutcome(connectionId);

  const { data: locked, error: lockError } = await db.rpc("quickbooks_try_lock", {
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
      .from("quickbooks_connections")
      .select(`${CONNECTION_COLUMNS}, orgs(timezone)`)
      .eq("id", connectionId)
      .maybeSingle();
    if (error) throw error;
    if (!row) {
      outcome.kind = "skipped";
      outcome.error = "The QuickBooks connection is gone.";
      return outcome;
    }

    const timezone =
      (row.orgs as unknown as { timezone: string } | null)?.timezone ?? "Asia/Kolkata";
    const today = todayInTimezone(timezone);
    let client: QuickBooksClient | null = null;

    try {
      client = clientFor(row);
      const homeCurrency = await homeCurrencyFor(row, client);
      outcome.writes_confirmed = await pushApprovedWrites(
        row.org_id,
        client,
        row.deposit_account_id,
      );

      const cursors = await readCursors(connectionId);
      const backfilling = Object.values(cursors).some(
        (c) => c.modified_since === null || c.backfill !== null,
      );
      outcome.kind = backfilling ? "backfill" : "incremental";
      runId = await startRun(row.org_id, connectionId, outcome.kind);

      for await (const batch of pullQuickBooks(client, {
        cursors,
        today,
        startedAt: new Date(),
        homeCurrency,
      })) {
        await applyBatch(connectionId, batch, outcome);
      }

      if (!backfilling && (await reconcileDue(connectionId))) {
        await finishRun(runId, outcome, client.calls, false);
        runId = null;
        runId = await startRun(row.org_id, connectionId, "reconcile");
        const reconcile = reconcileQuickBooks(client, {
          known: await knownInvoiceRefs(row.org_id),
          homeCurrency,
        });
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
      if (failure instanceof QuickBooksApiError && failure.kind === "budget") {
        outcome.paused = failure.message;
      } else if (failure instanceof QuickBooksAuthError && failure.code === "reauth_required") {
        outcome.error = "QuickBooks needs to be connected again.";
      } else {
        outcome.error = errorMessage(failure);
      }
    } finally {
      calls = client?.calls ?? 0;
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
      const { error: unlockError } = await db.rpc("quickbooks_unlock", {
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
  if (failure instanceof QuickBooksApiError && failure.tid) {
    return `${failure.message} (Intuit trace ${failure.tid})`;
  }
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
  batch: QuickBooksBatch,
  outcome: QuickBooksSyncOutcome,
): Promise<void> {
  const valid = quickBooksBatchSchema.parse(batch);
  const { data, error } = await getAdminSupabase().rpc("quickbooks_apply_batch", {
    p_connection: connectionId,
    p_batch: valid as unknown as Json,
  });
  if (error) throw error;
  const result = quickBooksBatchResultSchema.parse(data);
  outcome.batches += 1;
  for (const [name, value] of Object.entries(result)) {
    if (name === "skipped" || typeof value !== "number") continue;
    const key = name as keyof QuickBooksSyncOutcome["counts"];
    outcome.counts[key] = (outcome.counts[key] ?? 0) + value;
  }
  outcome.skipped.push(...result.skipped);
}

/** Posts this org's approved payments into QuickBooks, oldest approval first. */
async function pushApprovedWrites(
  orgId: string,
  client: QuickBooksClient,
  depositAccountId: string | null,
): Promise<number> {
  const db = getAdminSupabase();
  const { data: writes, error } = await db
    .from("quickbooks_writes")
    .select("id, reference, status, payload")
    .eq("org_id", orgId)
    .in("status", ["queued", "unknown"])
    .order("approved_at", { ascending: true })
    .limit(WRITES_PER_PASS);
  if (error) throw error;

  let confirmed = 0;
  for (const write of writes ?? []) {
    // Marked before the request: a pass that dies mid-request leaves it to be
    // looked up, not posted blind. Claimed only if it is still queued (or
    // already in flight): a write that disconnect cancelled since the read
    // above is not sent.
    if (!(await setWriteStatus(write.id, "unknown", null, "Sending to QuickBooks."))) continue;
    const result = await pushPayment(client, write as PendingQuickBooksWrite, depositAccountId);
    if (result.status === "confirmed") {
      confirmed += 1;
      await setWriteStatus(write.id, "confirmed", result.quickBooksPaymentId, null);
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
  quickBooksPaymentId: string | null,
  message: string | null,
): Promise<boolean> {
  const { data, error } = await getAdminSupabase().rpc("quickbooks_set_write_status", {
    p_write: writeId,
    p_status: status,
    ...(quickBooksPaymentId ? { p_quickbooks_payment_id: quickBooksPaymentId } : {}),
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
async function readCursors(connectionId: string): Promise<QuickBooksCursors> {
  const { data, error } = await getAdminSupabase()
    .from("quickbooks_sync_cursors")
    .select("object_type, modified_since, backfill")
    .eq("connection_id", connectionId);
  if (error) throw error;
  const read = (type: keyof QuickBooksCursors): QuickBooksCursor => {
    const row = data?.find((r) => r.object_type === type);
    const backfill = backfillSchema.safeParse(row?.backfill);
    return {
      modified_since: row?.modified_since ?? null,
      backfill: backfill.success ? backfill.data : null,
    };
  };
  return { customers: read("customers"), invoices: read("invoices"), payments: read("payments") };
}

/** Starts a run record. */
async function startRun(orgId: string, connectionId: string, kind: string): Promise<string> {
  const { data, error } = await getAdminSupabase()
    .from("quickbooks_sync_runs")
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
  outcome: QuickBooksSyncOutcome,
  calls: number,
  complete: boolean,
): Promise<void> {
  const { error } = await getAdminSupabase()
    .from("quickbooks_sync_runs")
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
    .from("quickbooks_sync_runs")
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

/** Every QuickBooks invoice id we hold that isn't void, a thousand rows at a time. */
async function knownInvoiceRefs(orgId: string): Promise<string[]> {
  const refs: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await getAdminSupabase()
      .from("invoices")
      .select("source_ref")
      .eq("org_id", orgId)
      .eq("source", "quickbooks")
      .neq("status", "void")
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    for (const row of data ?? []) if (row.source_ref) refs.push(row.source_ref);
    if (!data || data.length < 1000) return refs;
  }
}
