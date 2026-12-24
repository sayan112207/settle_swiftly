/**
 * The Tally integration's server side: pairing a connector, reporting its
 * state to Settings, and running sync passes through the gateway.
 *
 * Two kinds of caller:
 * - Signed-in owners and admins, through `/api/v1/integrations/tally/*`. These
 *   use the caller-bound client; the database functions check the role.
 * - The connector and the gateway, which have no user session. Those paths use
 *   the service-role client and the database functions granted only to it.
 */

import { getTallyGatewaySecret, getTallyGatewayUrl } from "@/lib/env.server";
import { ApiError, type Caller, validationError } from "@/lib/services/api.server";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Json } from "@/lib/supabase/types.gen";
import {
  tallyBatchResultSchema,
  tallyBatchSchema,
  type TallyBatch,
  type TallyBatchResult,
  type TallySkip,
} from "@/lib/tally/batch";
import { parseCompanies } from "@/lib/tally/map";
import {
  authenticateRequestSchema,
  gatewayTallyReplySchema,
  pairRequestSchema,
  statusReportSchema,
} from "@/lib/tally/protocol";
import { companiesRequest } from "@/lib/tally/requests";
import {
  generateDeviceToken,
  generatePairingCode,
  normalizePairingCode,
  sha256Hex,
} from "@/lib/tally/secrets";
import {
  financialYearEnd,
  indianFinancialYearStart,
  pullTally,
  reconcileTally,
  type SyncCursors,
  type TallyTransport,
} from "@/lib/tally/sync";
import { pushWrite, type PendingWrite } from "@/lib/tally/writes";
import { todayInTimezone } from "@/lib/services/dashboard-rules";
import { z } from "zod";

/** Pairing codes last ten minutes: long enough to install, short enough to leak harmlessly. */
const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/** At most this many receipts are posted to Tally per sync pass. */
const WRITES_PER_PASS = 20;

/** The weekly reconcile, which finds vouchers deleted in Tally. */
const RECONCILE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** Rows per page when listing our refs for the reconcile. */
const KNOWN_REFS_PAGE = 1000;

// ---------------------------------------------------------------------------
// Settings (signed-in owners and admins)
// ---------------------------------------------------------------------------

export type TallyStatus = {
  connection: {
    id: string;
    machine_name: string | null;
    connector_version: string | null;
    online: boolean;
    tally_reachable: boolean | null;
    tally_company_name: string | null;
    last_seen_at: string | null;
    last_synced_at: string | null;
    last_error: string | null;
  } | null;
  recent_runs: {
    kind: string;
    started_at: string;
    finished_at: string | null;
    counts: Json;
    error: string | null;
  }[];
};

/** A connector heard from within two heartbeats is online. */
const ONLINE_WITHIN_MS = 2 * 60 * 1000;

/** The org's live connection and its last few sync runs, for Settings. */
export async function getTallyStatus(caller: Caller): Promise<TallyStatus> {
  const { data: connection, error } = await caller.supabase
    .from("tally_connections")
    .select(
      "id, machine_name, connector_version, tally_reachable, tally_company_name, last_seen_at, last_synced_at, last_error",
    )
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!connection) return { connection: null, recent_runs: [] };

  const { data: runs, error: runsError } = await caller.supabase
    .from("tally_sync_runs")
    .select("kind, started_at, finished_at, counts, error")
    .eq("connection_id", connection.id)
    .order("started_at", { ascending: false })
    .limit(5);
  if (runsError) throw runsError;

  const seen = connection.last_seen_at ? Date.parse(connection.last_seen_at) : 0;
  return {
    connection: { ...connection, online: Date.now() - seen < ONLINE_WITHIN_MS },
    recent_runs: runs ?? [],
  };
}

/** Creates a pairing code for this org. The code is returned once and stored hashed. */
export async function createPairingCode(
  caller: Caller,
): Promise<{ code: string; expires_at: string }> {
  const code = generatePairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString();
  const { error } = await caller.supabase.rpc("tally_create_pairing_code", {
    p_org: caller.orgId,
    p_code_hash: await sha256Hex(code),
    p_expires_at: expiresAt,
  });
  if (error) throw error;
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at: expiresAt };
}

/** Revokes the org's connector and closes its socket at the gateway. */
export async function disconnectTally(caller: Caller): Promise<void> {
  const { data: live } = await caller.supabase
    .from("tally_connections")
    .select("id")
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  const { error } = await caller.supabase.rpc("tally_disconnect", { p_org: caller.orgId });
  if (error) throw error;
  if (live) await closeAtGateway(live.id, "revoked");
}

/** "Sync now" from Settings: owners and admins only. */
export async function syncNow(caller: Caller): Promise<SyncOutcome> {
  const { data: member, error } = await caller.supabase
    .from("org_members")
    .select("role")
    .eq("org_id", caller.orgId)
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (error) throw error;
  if (member?.role !== "owner" && member?.role !== "admin") {
    throw new ApiError(403, "forbidden", "Only workspace admins can sync Tally.");
  }
  const { data: live } = await caller.supabase
    .from("tally_connections")
    .select("id")
    .eq("org_id", caller.orgId)
    .is("revoked_at", null)
    .maybeSingle();
  if (!live) throw new ApiError(409, "not_connected", "Connect Tally first.");
  return syncConnection(live.id);
}

const queueReceiptSchema = z.object({
  payment_id: z.string().uuid(),
  deposit_ledger: z.string().trim().min(1, "Choose the bank or cash ledger in Tally.").max(200),
});

/** Database refusals from `tally_queue_receipt`, in words. */
const QUEUE_RECEIPT_ERRORS: Record<string, [number, string]> = {
  forbidden: [404, "Payment not found."],
  payment_already_in_tally: [409, "This payment came from Tally, so it's already there."],
  deposit_ledger_required: [422, "Choose the bank or cash ledger in Tally."],
  tally_not_connected: [409, "Connect Tally first."],
  invoice_not_from_tally: [
    409,
    "Only payments on invoices that came from Tally can be posted to Tally.",
  ],
  currency_not_supported: [409, "Only rupee payments can be posted to Tally."],
  write_exists: [409, "This payment is already waiting to go to Tally."],
};

/**
 * Asks for a payment to be posted to Tally as a receipt. It waits for an owner
 * or admin to approve it, then goes out on the next sync pass.
 */
export async function queueReceipt(caller: Caller, body: unknown): Promise<{ id: string }> {
  const parsed = queueReceiptSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { data, error } = await caller.supabase.rpc("tally_queue_receipt", {
    p_payment: parsed.data.payment_id,
    p_deposit_ledger: parsed.data.deposit_ledger,
  });
  if (error) {
    const known = Object.entries(QUEUE_RECEIPT_ERRORS).find(([code]) =>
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
  const { error } = await caller.supabase.rpc("tally_approve_write", { p_write: writeId });
  if (!error) return;
  if (error.message.includes("forbidden")) {
    throw new ApiError(403, "forbidden", "Only workspace admins can approve posting to Tally.");
  }
  if (error.message.includes("write_not_awaiting_approval")) {
    throw new ApiError(
      409,
      "not_awaiting_approval",
      "This has already been approved or cancelled.",
    );
  }
  if (error.code === "23505") {
    throw new ApiError(
      409,
      "invoice_busy",
      "Another receipt for this invoice is still on its way to Tally. Approve this one after it lands.",
    );
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Connector and gateway (no session)
// ---------------------------------------------------------------------------

/** `POST /api/v1/connector/pair`: swaps a pairing code for a device token. */
export async function redeemPairing(body: unknown): Promise<{
  device_token: string;
  connection_id: string;
  gateway_url: string;
}> {
  const parsed = pairRequestSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const token = generateDeviceToken();
  const { data, error } = await getAdminSupabase().rpc("tally_redeem_pairing_code", {
    p_code_hash: await sha256Hex(normalizePairingCode(parsed.data.code)),
    p_token_hash: await sha256Hex(token),
    p_machine_name: parsed.data.machine_name,
    p_connector_version: parsed.data.connector_version,
  });
  if (error) {
    if (error.message.includes("pairing_code_invalid")) {
      throw new ApiError(
        422,
        "pairing_code_invalid",
        "That code didn't work. Codes last 10 minutes and work once; create a new one in Settings.",
      );
    }
    throw error;
  }
  const row = data?.[0];
  if (!row) throw new Error("tally_redeem_pairing_code returned no row");
  // The connector this code replaced may still hold a socket at the gateway.
  if (row.replaced_connection_id) await closeAtGateway(row.replaced_connection_id, "replaced");
  return {
    device_token: token,
    connection_id: row.connection_id,
    gateway_url: `${getTallyGatewayUrl().replace(/^http/, "ws")}/connect`,
  };
}

/** The gateway asks who a device token belongs to before accepting a socket. */
export async function authenticateDevice(
  body: unknown,
): Promise<{ connection_id: string; org_id: string }> {
  const parsed = authenticateRequestSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { data, error } = await getAdminSupabase().rpc("tally_connection_for_token", {
    p_token_hash: await sha256Hex(parsed.data.token),
  });
  if (error) throw error;
  const row = data?.[0];
  // Its own code, so the gateway can tell a revoked device from its own
  // secret being refused (`unauthorized`), which must not unpair anyone.
  if (!row) throw new ApiError(401, "device_revoked", "This connector has been disconnected.");
  return row;
}

/** The gateway relays what the connector said about itself and Tally. */
export async function recordConnectorStatus(body: unknown): Promise<void> {
  const parsed = statusReportSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { connection_id: connectionId, ...status } = parsed.data;
  const { error } = await getAdminSupabase().rpc("tally_touch_connection", {
    p_connection: connectionId,
    p_status: status,
  });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Gateway client
// ---------------------------------------------------------------------------

/** Tally (or the path to it) couldn't answer. `code` says which part failed. */
export class TallyTransportError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TallyTransportError";
  }
}

/** Sends XML to Tally through the gateway and the connection's connector. */
export function gatewayTransport(connectionId: string): TallyTransport {
  return async (xml) => {
    const response = await fetch(`${getTallyGatewayUrl()}/connections/${connectionId}/tally`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${getTallyGatewaySecret()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ body: xml }),
      signal: AbortSignal.timeout(90_000),
    });
    const reply = gatewayTallyReplySchema.safeParse(await response.json().catch(() => null));
    if (!reply.success) {
      throw new TallyTransportError("gateway_error", `The gateway answered ${response.status}.`);
    }
    if (!reply.data.ok)
      throw new TallyTransportError(reply.data.error.code, reply.data.error.message);
    if (reply.data.status !== 200) {
      throw new TallyTransportError("http_error", `Tally answered HTTP ${reply.data.status}.`);
    }
    return reply.data.body;
  };
}

/** Tells the gateway to drop a connector's socket. Best effort. */
async function closeAtGateway(connectionId: string, reason: "revoked" | "replaced"): Promise<void> {
  try {
    await fetch(`${getTallyGatewayUrl()}/connections/${connectionId}/close`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${getTallyGatewaySecret()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ reason }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    // The token is already revoked; the gateway re-checks it on reconnect.
    console.warn("[tally] close at gateway failed", error);
  }
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export type SyncOutcome = {
  connection_id: string;
  ok: boolean;
  kind: "full" | "incremental" | "none";
  counts: Partial<Record<Exclude<keyof TallyBatchResult, "skipped"> | "writes_sent", number>>;
  skipped: TallySkip[];
  error: string | null;
};

/** The cron entry point: one pass for every live connection, one after another. */
export async function syncAllConnections(): Promise<SyncOutcome[]> {
  const { data, error } = await getAdminSupabase()
    .from("tally_connections")
    .select("id")
    .is("revoked_at", null);
  if (error) throw error;
  const outcomes: SyncOutcome[] = [];
  for (const { id } of data ?? []) outcomes.push(await syncConnection(id));
  return outcomes;
}

/**
 * One sync pass for one connection: pick the company, pull what changed,
 * apply it batch by batch, and record the run. Never throws for a Tally-side
 * problem; that is recorded on the connection and the run instead.
 */
export async function syncConnection(connectionId: string): Promise<SyncOutcome> {
  const db = getAdminSupabase();
  const outcome: SyncOutcome = {
    connection_id: connectionId,
    ok: false,
    kind: "none",
    counts: {},
    skipped: [],
    error: null,
  };

  const { data: connection, error } = await db
    .from("tally_connections")
    .select("id, org_id, tally_company_guid, tally_company_name, orgs(timezone)")
    .eq("id", connectionId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!connection) return { ...outcome, error: "Not connected." };

  const timezone =
    (connection.orgs as unknown as { timezone: string } | null)?.timezone ?? "Asia/Kolkata";
  const today = todayInTimezone(timezone);
  const transport = gatewayTransport(connectionId);

  let runId: string | null = null;
  try {
    const { name: company, guid: companyGuid } = await chooseCompany(connection, transport);
    // Writes go first, so this pass's pull reads them back and confirms them.
    outcome.counts.writes_sent = await pushApprovedWrites(
      connection.org_id,
      transport,
      { name: company, guid: companyGuid },
      today,
    );
    const cursors = await readCursors(connectionId);
    const kind = cursors.voucher === 0 ? "full" : "incremental";
    runId = await startRun(connection.org_id, connectionId, kind);
    outcome.kind = kind;

    const pass = await pullTally(transport, { company, cursors, today });
    outcome.skipped.push(...pass.skipped);
    for (const batch of pass.batches) await applyBatch(connectionId, batch, outcome);

    if (await reconcileDue(connectionId)) {
      const reconcileRun = await startRun(connection.org_id, connectionId, "reconcile");
      try {
        const known = await knownVoucherRefs(connection.org_id, indianFinancialYearStart(today));
        await applyBatch(
          connectionId,
          await reconcileTally(transport, { company, today, known }),
          outcome,
        );
      } catch (failure) {
        // Recorded as failed, so the next pass tries the reconcile again.
        await finishRun(
          reconcileRun,
          {},
          failure instanceof Error ? failure.message : "The reconcile failed.",
        );
        throw failure;
      }
      await finishRun(reconcileRun, {}, null);
    }

    if (pass.billWiseOff.length > 0) {
      outcome.skipped.push({
        kind: "account",
        ref: pass.billWiseOff.slice(0, 5).join(", "),
        reason:
          "Bill-by-bill is off for these ledgers in Tally, so their invoices can't be read one by one.",
      });
    }
    outcome.ok = true;
  } catch (failure) {
    outcome.error =
      failure instanceof TallyTransportError || failure instanceof Error
        ? failure.message
        : "The sync failed.";
    // Recorded on the connection without marking the connector as seen: a
    // failed pass says nothing about whether it is up.
    await db.rpc("tally_note_connection", {
      p_connection: connectionId,
      p_status: { last_error: outcome.error },
    });
  }
  if (runId) await finishRun(runId, { ...outcome.counts, skipped: outcome.skipped }, outcome.error);
  return outcome;
}

/**
 * Posts this org's approved receipts into Tally, oldest first, but only those
 * approved for the company that is open now. Each write's status is recorded
 * as soon as Tally answers, so a pass that dies halfway leaves nothing
 * ambiguous except the one write in flight, which is marked `unknown` and
 * searched for before it is tried again.
 */
async function pushApprovedWrites(
  orgId: string,
  transport: TallyTransport,
  company: { name: string; guid: string },
  today: string,
): Promise<number> {
  const db = getAdminSupabase();
  const { data: writes, error } = await db
    .from("tally_writes")
    .select("id, marker, payload")
    .eq("org_id", orgId)
    .eq("kind", "receipt")
    .eq("tally_company_guid", company.guid)
    .in("status", ["queued", "unknown"])
    .order("approved_at", { ascending: true })
    .limit(WRITES_PER_PASS);
  if (error) throw error;

  let sent = 0;
  for (const write of writes ?? []) {
    // Claimed before the request, and marked `unknown` in the same step: a
    // second pass running at once skips it, and if we die mid-request the
    // next pass searches Tally first.
    const { data: previous, error: claimError } = await db.rpc("tally_claim_write", {
      p_write: write.id,
      p_company_guid: company.guid,
    });
    if (claimError) throw claimError;
    if (!previous) continue;
    const outcome = await pushWrite(
      transport,
      company.name,
      { ...write, status: previous } as PendingWrite,
      today,
    );
    if (outcome.status === "sent") {
      sent += 1;
      await setWriteStatus(write.id, "sent", outcome.voucherGuid, null);
    } else {
      await setWriteStatus(write.id, outcome.status, null, outcome.error);
    }
    // Tally isn't there: stop rather than mark every remaining write.
    if (outcome.status === "queued") break;
  }
  return sent;
}

/** Records a write's progress. */
async function setWriteStatus(
  writeId: string,
  status: "sent" | "failed" | "unknown" | "queued",
  voucherGuid: string | null,
  message: string | null,
): Promise<void> {
  const { error } = await getAdminSupabase().rpc("tally_set_write_status", {
    p_write: writeId,
    p_status: status,
    ...(voucherGuid ? { p_voucher_guid: voucherGuid } : {}),
    ...(message ? { p_error: message } : {}),
  });
  if (error) throw error;
}

/**
 * The company to sync. First time: the one company open in Tally, which is
 * then remembered. After that: the remembered company must be open, or the
 * pass stops rather than read another company's books.
 */
async function chooseCompany(
  connection: { id: string; tally_company_guid: string | null; tally_company_name: string | null },
  transport: TallyTransport,
): Promise<{ name: string; guid: string }> {
  const companies = parseCompanies(await transport(companiesRequest()));
  if (connection.tally_company_guid) {
    const match = companies.find((company) => company.guid === connection.tally_company_guid);
    if (!match) {
      throw new TallyTransportError(
        "wrong_company",
        `Tally has a different company open. Open ${connection.tally_company_name ?? "the connected company"} to sync.`,
      );
    }
    return { name: match.name, guid: match.guid };
  }
  if (companies.length !== 1) {
    throw new TallyTransportError(
      "choose_company",
      companies.length === 0
        ? "No company is open in Tally. Open the company to connect."
        : "Several companies are open in Tally. For the first sync, open only the one to connect.",
    );
  }
  const [only] = companies as [(typeof companies)[number]];
  const { error } = await getAdminSupabase().rpc("tally_note_connection", {
    p_connection: connection.id,
    p_status: { tally_company_guid: only.guid, tally_company_name: only.name },
  });
  if (error) throw error;
  return { name: only.name, guid: only.guid };
}

/** The connection's alteration cursors; zero when it has never synced. */
async function readCursors(connectionId: string): Promise<SyncCursors> {
  const { data, error } = await getAdminSupabase()
    .from("tally_sync_cursors")
    .select("object_type, last_alter_id")
    .eq("connection_id", connectionId);
  if (error) throw error;
  const cursor = (type: string) =>
    data?.find((row) => row.object_type === type)?.last_alter_id ?? 0;
  return { ledger: cursor("ledger"), voucher: cursor("voucher") };
}

/** Validates a batch and applies it in one transaction, adding to the outcome's counts. */
async function applyBatch(connectionId: string, batch: TallyBatch, outcome: SyncOutcome) {
  const parsed = tallyBatchSchema.parse(batch);
  const { data, error } = await getAdminSupabase().rpc("tally_apply_batch", {
    p_connection: connectionId,
    p_batch: parsed as unknown as Json,
  });
  if (error) throw error;
  const result = tallyBatchResultSchema.parse(data);
  const { skipped, ...counts } = result;
  for (const [key, value] of Object.entries(counts) as [keyof typeof counts, number][]) {
    outcome.counts[key] = (outcome.counts[key] ?? 0) + value;
  }
  outcome.skipped.push(
    ...skipped.map((skip) => ({
      kind: (skip.kind === "account" || skip.kind === "payment"
        ? skip.kind
        : "invoice") as TallySkip["kind"],
      ref: skip.ref,
      reason: skip.reason,
    })),
  );
}

/** Opens a sync-run row and returns its id. */
async function startRun(
  orgId: string,
  connectionId: string,
  kind: "full" | "incremental" | "reconcile",
): Promise<string> {
  const { data, error } = await getAdminSupabase()
    .from("tally_sync_runs")
    .insert({ org_id: orgId, connection_id: connectionId, kind })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

/** Closes a sync-run row with what it did. */
async function finishRun(runId: string, counts: Record<string, unknown>, error: string | null) {
  const { error: updateError } = await getAdminSupabase()
    .from("tally_sync_runs")
    .update({ finished_at: new Date().toISOString(), counts: counts as Json, error })
    .eq("id", runId);
  // Logged, not thrown: the pass itself is over, and an unfinished run only
  // means the next reconcile check doesn't count it.
  if (updateError) console.error("[tally] couldn't close sync run", runId, updateError);
}

/** True when the last successful reconcile is over a week old. */
async function reconcileDue(connectionId: string): Promise<boolean> {
  const { data } = await getAdminSupabase()
    .from("tally_sync_runs")
    .select("started_at")
    .eq("connection_id", connectionId)
    .eq("kind", "reconcile")
    .not("finished_at", "is", null)
    .is("error", null)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return !data || Date.now() - Date.parse(data.started_at) > RECONCILE_EVERY_MS;
}

/**
 * Our Tally invoice and receipt refs dated in the current financial year,
 * read a page at a time: PostgREST caps one reply, and a ref missed here is a
 * deletion the reconcile never notices.
 */
async function knownVoucherRefs(orgId: string, yearStart: string): Promise<string[]> {
  const yearEnd = financialYearEnd(yearStart);
  const refs: string[] = [];
  for (let from = 0; ; from += KNOWN_REFS_PAGE) {
    const { data, error } = await getAdminSupabase()
      .from("invoices")
      .select("source_ref")
      .eq("org_id", orgId)
      .eq("source", "tally")
      .neq("status", "void")
      .gte("issue_date", yearStart)
      .lte("issue_date", yearEnd)
      .order("id")
      .range(from, from + KNOWN_REFS_PAGE - 1);
    if (error) throw error;
    for (const row of data ?? []) if (row.source_ref) refs.push(row.source_ref);
    if ((data ?? []).length < KNOWN_REFS_PAGE) break;
  }
  for (let from = 0; ; from += KNOWN_REFS_PAGE) {
    const { data, error } = await getAdminSupabase()
      .from("payments")
      .select("source_ref")
      .eq("org_id", orgId)
      .eq("source", "tally")
      .gte("paid_on", yearStart)
      .lte("paid_on", yearEnd)
      .order("id")
      .range(from, from + KNOWN_REFS_PAGE - 1);
    if (error) throw error;
    for (const row of data ?? []) if (row.source_ref) refs.push(row.source_ref);
    if ((data ?? []).length < KNOWN_REFS_PAGE) break;
  }
  return refs;
}
