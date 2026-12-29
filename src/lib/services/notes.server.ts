/**
 * Credit and debit notes on the server. Every change goes through the
 * `note_create` and `note_action` database functions, which check the role,
 * the GST window and the invoice value and work out the tax.
 */

import { getReminderSenderEmail } from "@/lib/env.server";
import { formatINR, formatShortDate } from "@/lib/format";
import { ledger } from "@/lib/notes/rules";
import {
  newNoteSchema,
  noteActionSchema,
  type InvoiceLedger,
  type NoteInvoice,
  type Notes,
  type NoteView,
} from "@/lib/schemas/notes";
import {
  ApiError,
  fetchAllPages,
  resolveCaller,
  validationError,
  type Caller,
} from "@/lib/services/api.server";
import { todayInTimezone } from "@/lib/services/dashboard-rules";
import { senderHeader } from "@/lib/services/reminder-copy";
import { emailQuotaRemaining, sendEmail } from "@/lib/services/smtp2go.server";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Database } from "@/lib/supabase/types.gen";

type NoteRow = Database["public"]["Tables"]["adjustment_notes"]["Row"];

type InvoiceRow = {
  id: string;
  account_id: string;
  invoice_number: string;
  amount: number;
  notes_net: number;
  issue_date: string;
  due_date: string;
  status: string;
  payments: { amount: number; paid_on: string; reference: string | null }[];
  accounts: { name: string };
};

const INVOICE_COLUMNS =
  "id, account_id, invoice_number, amount, notes_net, issue_date, due_date, status, " +
  "payments(amount, paid_on, reference), accounts!inner(name)";

/** Statuses a note can be raised against. */
const NOTEABLE = ["open", "partially_paid", "paid"] as const;

const cents = (n: number) => Math.round(Number(n) * 100);

/** Whether the caller may approve, issue and record responses. */
async function canApprove({ supabase, orgId, userId }: Caller): Promise<boolean> {
  const { data, error } = await supabase
    .from("org_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data?.role === "owner" || data?.role === "admin";
}

/** The org's invoices that notes can be raised against, or just `invoiceId`. */
async function loadInvoices({ supabase, orgId }: Caller, invoiceId?: string) {
  return (await fetchAllPages((from, to) => {
    let query = supabase
      .from("invoices")
      .select(INVOICE_COLUMNS)
      .eq("org_id", orgId)
      .eq("currency", "INR")
      .in("status", [...NOTEABLE]);
    if (invoiceId) query = query.eq("id", invoiceId);
    return query.order("id").range(from, to);
  })) as unknown as InvoiceRow[];
}

/** The org's notes, newest first. */
async function loadNotes({ supabase, orgId }: Caller, invoiceId?: string) {
  return fetchAllPages((from, to) => {
    let query = supabase.from("adjustment_notes").select("*").eq("org_id", orgId);
    if (invoiceId) query = query.eq("invoice_id", invoiceId);
    return query
      .order("note_date", { ascending: false })
      .order("seq", { ascending: false })
      .order("id")
      .range(from, to);
  });
}

/** An invoice as the note form needs it. */
function invoiceView(invoice: InvoiceRow, notes: readonly NoteRow[]): NoteInvoice {
  const paid = invoice.payments.reduce((sum, p) => sum + cents(p.amount), 0);
  // Mirrors note_create: credit notes, less those a debit note reversed.
  const used = notes
    .filter((n) => n.invoice_id === invoice.id && n.status !== "cancelled")
    .filter((n) => n.kind === "credit" || n.reverses_id !== null)
    .reduce((sum, n) => sum + (n.kind === "credit" ? 1 : -1) * cents(n.total), 0);
  const open = cents(invoice.amount) + cents(invoice.notes_net) - paid;
  return {
    id: invoice.id,
    number: invoice.invoice_number,
    account_name: invoice.accounts.name,
    amount: Number(invoice.amount),
    open: invoice.status === "paid" ? 0 : Math.max(0, open) / 100,
    issue_date: invoice.issue_date,
    creditable: Math.max(0, cents(invoice.amount) - used) / 100,
  };
}

/** A stored note as the screens read it. */
function noteView(
  note: NoteRow,
  invoice: InvoiceRow,
  reversed: ReadonlySet<string | null>,
): NoteView {
  return {
    id: note.id,
    kind: note.kind as NoteView["kind"],
    number: note.number,
    note_date: note.note_date,
    reason: note.reason,
    lines: note.lines as NoteView["lines"],
    supply: note.supply as NoteView["supply"],
    taxable: Number(note.taxable),
    cgst: Number(note.cgst),
    sgst: Number(note.sgst),
    igst: Number(note.igst),
    total: Number(note.total),
    status: note.status as NoteView["status"],
    recipient_status: note.recipient_status as NoteView["recipient_status"],
    rejection_kept: note.rejection_kept,
    books_ref: note.books_ref,
    from_discount: note.offer_id !== null,
    reversed: reversed.has(note.id),
    invoice_id: note.invoice_id,
    invoice_number: invoice.invoice_number,
    account_name: invoice.accounts.name,
  };
}

/** Views of `notes`, dropping any whose invoice has since been closed off. */
function noteViews(notes: readonly NoteRow[], invoices: readonly InvoiceRow[]): NoteView[] {
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const reversed = new Set(notes.map((n) => n.reverses_id));
  return notes.flatMap((note) => {
    const invoice = byId.get(note.invoice_id);
    return invoice ? [noteView(note, invoice, reversed)] : [];
  });
}

/** `GET /api/v1/notes` */
export async function buildNotes(): Promise<Notes> {
  const caller = await resolveCaller();
  const [approve, invoices, notes] = await Promise.all([
    canApprove(caller),
    loadInvoices(caller),
    loadNotes(caller),
  ]);
  return {
    today: todayInTimezone(caller.timezone),
    can_approve: approve,
    notes: noteViews(notes, invoices),
    invoices: invoices
      .map((i) => invoiceView(i, notes))
      .sort((a, b) => b.issue_date.localeCompare(a.issue_date)),
  };
}

/** `GET /api/v1/invoices/{id}/ledger` */
export async function buildInvoiceLedger(invoiceId: string): Promise<InvoiceLedger> {
  const caller = await resolveCaller();
  const [approve, [invoice], notes] = await Promise.all([
    canApprove(caller),
    loadInvoices(caller, invoiceId),
    loadNotes(caller, invoiceId),
  ]);
  if (!invoice) throw new ApiError(404, "not_found", "We couldn't find that invoice.");
  // Only what has changed the balance: issued notes, and applied discounts.
  const counted = notes.filter(
    (n) =>
      n.status !== "cancelled" &&
      (n.status === "issued" || n.status === "sent" || n.offer_id !== null),
  );
  return {
    today: todayInTimezone(caller.timezone),
    can_approve: approve,
    invoice: invoiceView(invoice, notes),
    notes: noteViews(notes, [invoice]),
    entries: ledger(
      {
        number: invoice.invoice_number,
        amount: Number(invoice.amount),
        issue_date: invoice.issue_date,
        due_date: invoice.due_date,
      },
      // Same-day notes read in the order they were raised.
      [...counted]
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((n) => ({
          kind: n.kind as NoteView["kind"],
          number: n.number,
          note_date: n.note_date,
          reason: n.reason,
          total: Number(n.total),
        })),
      invoice.payments.map((p) => ({ ...p, amount: Number(p.amount) })),
    ),
  };
}

const DATABASE_ERRORS: Record<string, [number, string]> = {
  not_found: [404, "We couldn't find that."],
  forbidden: [403, "Only owners and admins can do that."],
  invoice_closed: [409, "This invoice can't take a note."],
  bad_date: [422, "Date the note between the invoice date and today."],
  bad_note: [422, "Check the lines on this note."],
  gst_window_closed: [
    422,
    "The GST window for this invoice has closed. Raise a commercial credit note at 0% GST.",
  ],
  over_invoice: [422, "Credit notes can't add up to more than the invoice value."],
  already_reversed: [409, "This note already has a reversal."],
  wrong_state: [409, "This note has moved on. Refresh and retry."],
};

/** A database function's refusal as an API error; anything else is passed on. */
function refusal(error: { message: string }): unknown {
  const found = DATABASE_ERRORS[error.message];
  return found ? new ApiError(found[0], error.message, found[1]) : error;
}

/** `POST /api/v1/notes` */
export async function createNote(body: unknown): Promise<{ id: string }> {
  const parsed = newNoteSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const note = parsed.data;
  const caller = await resolveCaller();
  if (note.issue && !(await canApprove(caller))) {
    throw new ApiError(403, "forbidden", "Only owners and admins can issue a note.");
  }
  const { data: id, error } = await caller.supabase.rpc("note_create", {
    p_invoice: note.invoice_id,
    p_kind: note.kind,
    p_date: note.note_date,
    p_reason: note.reason,
    p_lines: note.lines,
    p_supply: note.supply,
  });
  if (error) throw refusal(error);
  if (note.issue) {
    const issued = await caller.supabase.rpc("note_action", { p_note: id, p_action: "issue" });
    if (issued.error) throw refusal(issued.error);
  }
  return { id };
}

/** Emails an issued note to the account's first contact, then marks it sent. */
async function sendNote(caller: Caller, noteId: string): Promise<void> {
  const { supabase, orgId } = caller;
  if (!(await canApprove(caller))) {
    throw new ApiError(403, "forbidden", "Only owners and admins can send a note.");
  }
  const found = await supabase
    .from("adjustment_notes")
    .select("*, invoices!inner(invoice_number, account_id)")
    .eq("org_id", orgId)
    .eq("id", noteId)
    .maybeSingle();
  if (found.error) throw found.error;
  const note = found.data as unknown as
    (NoteRow & { invoices: { invoice_number: string; account_id: string } }) | null;
  if (!note) throw new ApiError(404, "not_found", "We couldn't find that note.");
  if (note.status !== "issued" && note.status !== "sent") {
    throw new ApiError(409, "wrong_state", "Issue the note before sending it.");
  }
  const contacts = await supabase
    .from("contacts")
    .select("id, name, email")
    .eq("org_id", orgId)
    .eq("account_id", note.invoices.account_id)
    .eq("is_active", true)
    .eq("channel_email", true)
    .eq("do_not_contact", false)
    .neq("delivery_state", "bounced")
    .order("priority")
    .order("sort_order");
  if (contacts.error) throw contacts.error;
  const contact = contacts.data.find((c) => c.email);
  if (!contact) {
    throw new ApiError(422, "no_contact", "Add an email contact for this account first.");
  }
  if ((await emailQuotaRemaining()) < 1) {
    throw new ApiError(429, "quota", "This month's email quota is used up.");
  }
  const org = await supabase.from("orgs").select("name").eq("id", orgId).single();
  if (org.error) throw org.error;

  const title = `${note.kind === "credit" ? "Credit" : "Debit"} note ${note.number}`;
  const subject = `${title} against invoice ${note.invoices.invoice_number}`;
  const textBody = [
    `Hi ${contact.name},`,
    `We have raised ${title.toLowerCase().replace(note.number.toLowerCase(), note.number)} dated ` +
      `${formatShortDate(note.note_date)} against invoice ${note.invoices.invoice_number}.`,
    [
      `Reason: ${note.reason}`,
      `Value: ${formatINR(Number(note.taxable).toFixed(2))}`,
      `GST: ${formatINR((Number(note.total) - Number(note.taxable)).toFixed(2))}`,
      `Total: ${formatINR(Number(note.total).toFixed(2))}`,
    ].join("\n"),
    `This ${note.kind === "credit" ? "reduces" : "adds to"} what is due on that invoice.`,
    `Thank you,\n${org.data.name}`,
  ].join("\n\n");

  const admin = getAdminSupabase();
  // Recorded before sending, so a delivery bounce has a row to attach to.
  const record = await admin
    .from("email_sends")
    .insert({
      org_id: orgId,
      purpose: "reminder",
      to_email: contact.email!,
      subject,
      contact_id: contact.id,
      status: "queued",
    })
    .select("id")
    .single();
  if (record.error) throw record.error;
  const result = await sendEmail({
    sender: senderHeader(org.data.name, getReminderSenderEmail()),
    to: contact.email!,
    subject,
    textBody,
  }).catch((thrown: unknown) => ({
    ok: false as const,
    error: `The send did not complete and may still have been delivered: ${String(thrown)}`,
  }));
  const recorded = await admin
    .from("email_sends")
    .update(
      result.ok
        ? {
            status: "sent",
            provider_message_id: result.providerMessageId,
            sent_at: new Date().toISOString(),
          }
        : { status: "failed", error: result.error },
    )
    .eq("id", record.data.id);
  if (recorded.error) throw recorded.error;
  if (!result.ok) throw new ApiError(502, "send_failed", "The email didn't go. Please try again.");
  const stamped = await admin
    .from("adjustment_notes")
    .update({ status: "sent", sent_at: new Date().toISOString() })
    .eq("id", note.id);
  if (stamped.error) throw stamped.error;
}

/** `POST /api/v1/notes/{id}` */
export async function actOnNote(noteId: string, body: unknown): Promise<void> {
  const parsed = noteActionSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const command = parsed.data;
  const caller = await resolveCaller();
  if (command.action === "send") return sendNote(caller, noteId);
  const value =
    command.action === "booked"
      ? command.reference
      : command.action === "supply"
        ? command.supply
        : undefined;
  const { error } = await caller.supabase.rpc("note_action", {
    p_note: noteId,
    p_action: command.action,
    ...(value === undefined ? {} : { p_value: value }),
  });
  if (error) throw refusal(error);
}
