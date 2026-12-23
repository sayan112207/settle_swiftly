import { z } from "zod";

import { formatINR, formatShortDate } from "@/lib/format";
import { moneyString } from "@/lib/schemas/dashboard";
import {
  advocateRefSchema,
  isoDate,
  matterRouteSchema,
  matterStageSchema,
  type Attachment,
  type EligibleResponse,
  type MatterBrief,
  type MatterDetail,
  type MatterStage,
  type MatterSummary,
  type ThreadEntry,
  type ThreadMessage,
} from "@/lib/schemas/legal";
import {
  istDateOf,
  nextStepForStage,
  stageLabel,
  statutoryRoutesOpen,
} from "@/lib/services/legal-rules";

/**
 * Turns the legal RPCs' raw rows into the contract's shapes. Pure — no
 * Supabase, no request — so the sentences a person reads are unit-tested in
 * `legal-shape.test.ts`.
 *
 * The RPCs return facts (stage, dates, names); every backend-composed string
 * in docs/legal-contract.md §4 is written here.
 */

const timestamp = z.string().datetime({ offset: true });

const rawEligibleSchema = z.object({
  seller: z.object({
    udyam_registered: z.boolean(),
    enterprise_size: z.enum(["micro", "small", "medium"]).nullable(),
    is_trader: z.boolean(),
  }),
  open_matter_count: z.number().int().nonnegative(),
  items: z.array(
    z.object({
      invoice_id: z.string().uuid(),
      invoice_number: z.string(),
      account_id: z.string().uuid(),
      account_name: z.string(),
      amount_outstanding: z.union([z.number(), z.string()]),
      days_overdue: z.number().int(),
      follow_ups: z.number().int(),
      last_contact_on: isoDate.nullable(),
      disputed: z.boolean(),
      open_matter_id: z.string().uuid().nullable(),
    }),
  ),
});

const rawDocumentSchema = z.object({
  document_id: z.string().uuid(),
  name: z.string(),
  size_bytes: z.number().int(),
  added_by: z.enum(["business", "advocate"]),
  added_at: timestamp,
});

export const rawUploadSchema = rawDocumentSchema.extend({ storage_key: z.string().min(1) });

const eventKindSchema = z.enum([
  "opened",
  "accepted",
  "stage_changed",
  "deadline_set",
  "deadline_cleared",
  "chat_extended",
  "chat_deleted",
]);

export const rawEntrySchema = z.object({
  entry_id: z.string().uuid(),
  type: z.enum(["message", "event"]),
  author_role: z.enum(["business", "advocate"]).nullable(),
  author_name: z.string().nullable(),
  at: timestamp,
  body: z.string().nullable(),
  withdrawn_at: timestamp.nullable(),
  event_kind: eventKindSchema.nullable(),
  event_stage: matterStageSchema.nullable(),
  event_date: isoDate.nullable(),
  attachments: z.array(rawDocumentSchema),
});

export const rawSummarySchema = z.object({
  matter_id: z.string().uuid(),
  account_id: z.string().uuid(),
  account_name: z.string(),
  client_name: z.string(),
  invoice_numbers: z.array(z.string()),
  amount: moneyString,
  route: matterRouteSchema,
  advocate: advocateRefSchema.nullable(),
  stage: matterStageSchema,
  last_update_at: timestamp,
  next_deadline_on: isoDate.nullable(),
  unread: z.boolean(),
});

export const rawDetailSchema = rawSummarySchema.extend({
  viewer: z.enum(["business", "advocate"]),
  opened_on: isoDate,
  demand_period_days: z.number().int().nullable(),
  advocate_accepted: z.boolean(),
  closed_on: isoDate.nullable(),
  linked_invoices: z.array(
    z.object({
      invoice_id: z.string().uuid(),
      invoice_number: z.string(),
      amount_outstanding: moneyString,
      days_overdue: z.number().int(),
    }),
  ),
  costs: z.array(z.object({ label: z.string(), amount: moneyString, paid_on: isoDate.nullable() })),
  documents: z.array(rawDocumentSchema),
  thread: z.array(rawEntrySchema),
  chat_expires_at: timestamp,
  chat_deleted_at: timestamp.nullable(),
  brief_facts: z
    .object({
      follow_ups: z.number().int(),
      last_contact_on: isoDate.nullable(),
      udyam_registered: z.boolean(),
      enterprise_size: z.enum(["micro", "small", "medium"]).nullable(),
      is_trader: z.boolean(),
    })
    .nullable(),
});

export type RawEntry = z.infer<typeof rawEntrySchema>;
export type RawSummary = z.infer<typeof rawSummarySchema>;
export type RawDetail = z.infer<typeof rawDetailSchema>;

/** Postgres numeric arrives as a string through jsonb casts, or a number without one. */
function money(value: number | string): string {
  return typeof value === "number" ? value.toFixed(2) : value;
}

export const LOCK_DISPUTED = "This invoice is disputed. Resolve the dispute before escalating it.";
export const LOCK_OPEN_MATTER = "A matter is already open for this account.";

/** `GET /api/v1/legal/eligible`, with lock reasons composed. */
export function shapeEligible(raw: unknown, asOf: Date): EligibleResponse {
  const parsed = rawEligibleSchema.parse(raw);
  return {
    as_of: asOf.toISOString(),
    seller: parsed.seller,
    open_matter_count: parsed.open_matter_count,
    items: parsed.items.map((row) => ({
      invoice_id: row.invoice_id,
      invoice_number: row.invoice_number,
      account_id: row.account_id,
      account_name: row.account_name,
      amount_outstanding: money(row.amount_outstanding),
      days_overdue: row.days_overdue,
      follow_ups: row.follow_ups,
      last_contact_on: row.last_contact_on,
      // An open matter outranks a dispute: it says where the invoice already is.
      lock: row.open_matter_id
        ? { reason: LOCK_OPEN_MATTER, matter_id: row.open_matter_id }
        : row.disputed
          ? { reason: LOCK_DISPUTED, matter_id: null }
          : null,
    })),
  };
}

/** "21 Aug" — the day and month of a calendar date, as next steps name it. */
function dayMonth(isoDay: string): string {
  return formatShortDate(isoDay).replace(/\s\d{4}$/, "");
}

/** The matters-list line. Before acceptance it names the advocate. */
export function composeNextStep(
  stage: MatterStage,
  deadlineOn: string | null,
  advocateName: string | null,
): string {
  if (stage === "awaiting_acceptance" && advocateName) {
    return `Waiting for ${advocateName} to accept`;
  }
  return nextStepForStage(stage, deadlineOn);
}

/** The label beside the next deadline in the matter header. */
export function deadlineLabel(stage: MatterStage): string {
  return stage === "notice_issued" || stage === "awaiting_response"
    ? "Response due"
    : "Next deadline";
}

/** An event's line in the thread, e.g. "Stage changed to Notice issued by Meera Raghavan". */
export function eventLabel(entry: RawEntry, advocateName: string | null): string {
  const actor = entry.author_name ?? "Someone";
  switch (entry.event_kind) {
    case "opened":
      return advocateName ? `Matter sent to ${advocateName}` : "Matter opened";
    case "accepted":
      return `Matter accepted by ${actor}`;
    case "stage_changed":
      return entry.event_stage
        ? `Stage changed to ${stageLabel(entry.event_stage)} by ${actor}`
        : `Stage changed by ${actor}`;
    case "deadline_set":
      return entry.event_date
        ? `Deadline set to ${dayMonth(entry.event_date)} by ${actor}`
        : `Deadline set by ${actor}`;
    case "deadline_cleared":
      return `Deadline cleared by ${actor}`;
    case "chat_extended":
      return entry.event_date
        ? `Chat kept until ${dayMonth(entry.event_date)} by ${actor}`
        : `Chat kept 30 days longer by ${actor}`;
    case "chat_deleted":
      return "Messages and files deleted after the retention period";
    default:
      return "Matter updated";
  }
}

/** A stored document as the contract's Attachment, dated in IST. */
export function shapeAttachment(raw: z.infer<typeof rawDocumentSchema>): Attachment {
  return {
    document_id: raw.document_id,
    name: raw.name,
    size_bytes: raw.size_bytes,
    added_by: raw.added_by,
    added_on: istDateOf(raw.added_at),
  };
}

/** A message entry. Throws if the row is an event. */
export function shapeMessage(raw: RawEntry): ThreadMessage {
  if (raw.type !== "message" || !raw.author_role) {
    throw new Error(`Entry ${raw.entry_id} is not a message`);
  }
  return {
    type: "message",
    entry_id: raw.entry_id,
    author: { role: raw.author_role, name: raw.author_name || "Unknown" },
    sent_at: raw.at,
    body: raw.withdrawn_at ? "" : (raw.body ?? ""),
    attachments: raw.attachments.map(shapeAttachment),
    withdrawn_at: raw.withdrawn_at,
  };
}

/** One thread entry: messages as sent, events with a composed label. */
export function shapeEntry(raw: RawEntry, advocateName: string | null): ThreadEntry {
  if (raw.type === "message") return shapeMessage(raw);
  return {
    type: "event",
    entry_id: raw.entry_id,
    at: raw.at,
    label: eventLabel(raw, advocateName),
    attachments: raw.attachments.map(shapeAttachment),
  };
}

/** A matter as the lists show it. `unread` only means something to the advocate. */
export function shapeSummary(raw: RawSummary, viewer: "business" | "advocate"): MatterSummary {
  return {
    matter_id: raw.matter_id,
    account_id: raw.account_id,
    account_name: raw.account_name,
    client_name: raw.client_name,
    invoice_numbers: raw.invoice_numbers,
    amount: raw.amount,
    route: raw.route,
    advocate: raw.advocate,
    stage: raw.stage,
    last_update_on: istDateOf(raw.last_update_at),
    next_step: composeNextStep(raw.stage, raw.next_deadline_on, raw.advocate?.name ?? null),
    unread: viewer === "advocate" && raw.unread,
  };
}

/** The advocate's brief: the claim on one screen, from facts in the record. */
export function composeBrief(raw: RawDetail): MatterBrief | null {
  const facts = raw.brief_facts;
  if (!facts) return null;
  const invoices =
    raw.invoice_numbers.length === 1 ? "Invoice" : `${raw.invoice_numbers.length} invoices`;
  const followUps =
    facts.follow_ups === 1 ? "1 reminder sent" : `${facts.follow_ups} reminders sent`;
  const documentCount = raw.documents.length;
  return {
    claim: `${formatINR(raw.amount)} · ${invoices} ${raw.invoice_numbers.join(", ")}`,
    debtor: raw.account_name,
    creditor: raw.client_name,
    prior_demand: facts.last_contact_on
      ? `${followUps}, the last on ${formatShortDate(facts.last_contact_on)}`
      : followUps,
    statutory: statutoryRoutesOpen(facts)
      ? `Udyam-registered ${facts.enterprise_size} enterprise. Section 43B(h) and MSEFC are open.`
      : "Not a registered micro or small manufacturer or service provider. Section 43B(h) and MSEFC don't apply.",
    documents:
      documentCount === 0
        ? "None yet. Ask the client in the thread."
        : `${documentCount} ${documentCount === 1 ? "file" : "files"} in the record`,
  };
}

/**
 * A matter in full, for its viewer. The brief is the advocate's only; the
 * chat's expiry is null once the retention purge has deleted it.
 */
export function shapeDetail(raw: RawDetail): MatterDetail {
  const advocateName = raw.advocate?.name ?? null;
  return {
    ...shapeSummary(raw, raw.viewer),
    viewer: raw.viewer,
    opened_on: raw.opened_on,
    demand_period_days: raw.demand_period_days,
    next_deadline: raw.next_deadline_on
      ? { on: raw.next_deadline_on, label: deadlineLabel(raw.stage) }
      : null,
    advocate_accepted: raw.advocate_accepted,
    closed_on: raw.closed_on,
    linked_invoices: raw.linked_invoices,
    costs: raw.costs,
    documents: raw.documents.map(shapeAttachment),
    thread: raw.thread.map((entry) => shapeEntry(entry, advocateName)),
    brief: raw.viewer === "advocate" ? composeBrief(raw) : null,
    // shortcut: no client phone is stored yet and the contract requires one, so
    // the contact card stays hidden; the thread is the channel. Add when the
    // business can name a legal contact.
    client_contact: null,
    chat_expires_at: raw.chat_deleted_at ? null : raw.chat_expires_at,
    chat_deleted_on: raw.chat_deleted_at ? istDateOf(raw.chat_deleted_at) : null,
  };
}

/** Whether the file's first bytes match what its extension claims. */
export function contentMatchesExtension(extension: string, head: Uint8Array): boolean {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => head[i] === byte);
  switch (extension) {
    case "pdf":
      return starts(0x25, 0x50, 0x44, 0x46, 0x2d); // %PDF-
    case "png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "jpg":
    case "jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "docx":
    case "xlsx":
      return starts(0x50, 0x4b, 0x03, 0x04); // zip container
    default:
      return false;
  }
}
