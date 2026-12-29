/**
 * Early payment discounts on the server: makes offers on eligible invoices,
 * reads where each stands from the payments table, and carries out what a
 * person decides. The rules are in `early-discount/rules.ts`.
 */

import { offerEmail } from "@/lib/early-discount/email";
import {
  addDays,
  DEFAULT_POLICY,
  discountAmount,
  ineligibleReason,
  isQuotable,
  offerState,
  payByDate,
  type DiscountPolicy,
} from "@/lib/early-discount/rules";
import { getReminderSenderEmail } from "@/lib/env.server";
import {
  discountPolicyBodySchema,
  offerActionSchema,
  type Discounts,
  type InvoiceOffer,
  type OfferView,
} from "@/lib/schemas/discounts";
import {
  ApiError,
  fetchAllPages,
  resolveCaller,
  validationError,
  type Caller,
  type Supabase,
} from "@/lib/services/api.server";
import { todayInTimezone, type IsoDate } from "@/lib/services/dashboard-rules";
import { gradesByAccount } from "@/lib/services/payer-grades.server";
import { senderHeader } from "@/lib/services/reminder-copy";
import { emailQuotaRemaining, sendEmail } from "@/lib/services/smtp2go.server";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Database } from "@/lib/supabase/types.gen";

type OfferRow = Database["public"]["Tables"]["invoice_discount_offers"]["Row"];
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
  disputed_at: string | null;
  payments: { amount: number; paid_on: string }[];
  accounts: { name: string; paused_at: string | null; archived_at: string | null };
};

const INVOICE_COLUMNS =
  "id, account_id, invoice_number, amount, notes_net, issue_date, due_date, status, " +
  "disputed_at, " +
  "payments(amount, paid_on), accounts!inner(name, paused_at, archived_at)";

/** `.in()` travels in the URL; keep each list short. */
const CHUNK = 100;

/** The org's offer, or the defaults (switched off) until someone saves one. */
export async function loadPolicy(supabase: Supabase, orgId: string): Promise<DiscountPolicy> {
  const { data, error } = await supabase
    .from("discount_policies")
    .select("*")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_POLICY;
  return {
    enabled: data.enabled,
    percent: Number(data.percent),
    days: data.days,
    grades: data.grades as DiscountPolicy["grades"],
    minimum: Number(data.minimum),
    grace_days: data.grace_days,
    note_type: data.note_type as DiscountPolicy["note_type"],
    gst_rate: Number(data.gst_rate),
    remind: data.remind,
  };
}

/** Invoices by id, with their payments and account. */
async function loadInvoices(supabase: Supabase, orgId: string, ids: readonly string[]) {
  const rows: InvoiceRow[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("invoices")
      .select(INVOICE_COLUMNS)
      .eq("org_id", orgId)
      .in("id", ids.slice(i, i + CHUNK));
    if (error) throw error;
    rows.push(...(data as unknown as InvoiceRow[]));
  }
  return new Map(rows.map((row) => [row.id, row]));
}

/** The invoice total after credit and debit notes. */
const billed = (invoice: InvoiceRow) =>
  Math.round((Number(invoice.amount) + Number(invoice.notes_net)) * 100) / 100;

/** An offer row, its invoice and its note as the screens read them. */
function view(
  offer: OfferRow,
  invoice: InvoiceRow,
  note: NoteRow | undefined,
  today: IsoDate,
): OfferView {
  const terms = {
    amount: Number(offer.amount),
    ends_on: offer.ends_on,
    pay_by: offer.pay_by,
    status: offer.status as "open" | "taken" | "lapsed" | "withdrawn",
    withdrawn_on: offer.withdrawn_on,
    closed_reason: offer.closed_reason,
  };
  const payments = invoice.payments.map((p) => ({ amount: Number(p.amount), paid_on: p.paid_on }));
  // This offer's own note is the discount itself: add it back to the total.
  const total = billed(invoice) + (note ? Number(note.total) : 0);
  return {
    id: offer.id,
    invoice_id: invoice.id,
    invoice_number: invoice.invoice_number,
    account_name: invoice.accounts.name,
    invoice_amount: total,
    percent: Number(offer.percent),
    amount: terms.amount,
    ends_on: offer.ends_on,
    pay_by: offer.pay_by,
    state: offerState(terms, total, payments, today),
    paid: payments.reduce((sum, p) => sum + Math.round(p.amount * 100), 0) / 100,
    sent_at: offer.sent_at,
    credit_note: note
      ? {
          number: note.number,
          note_type: Number(note.total) > Number(note.taxable) ? "gst" : "commercial",
          value: Number(note.taxable),
          gst: Math.round((Number(note.total) - Number(note.taxable)) * 100) / 100,
          total: Number(note.total),
          status: note.status === "draft" || note.status === "approved" ? "draft" : "issued",
        }
      : null,
  };
}

/** Every offer the org has made, newest first. */
async function loadOffers(supabase: Supabase, orgId: string, today: IsoDate, invoiceId?: string) {
  const [offers, notes] = await Promise.all([
    fetchAllPages((from, to) => {
      let query = supabase.from("invoice_discount_offers").select("*").eq("org_id", orgId);
      if (invoiceId) query = query.eq("invoice_id", invoiceId);
      return query.order("created_at", { ascending: false }).order("id").range(from, to);
    }),
    fetchAllPages((from, to) =>
      supabase
        .from("adjustment_notes")
        .select("*")
        .eq("org_id", orgId)
        .not("offer_id", "is", null)
        .order("id")
        .range(from, to),
    ),
  ]);
  const invoices = await loadInvoices(supabase, orgId, [
    ...new Set(offers.map((o) => o.invoice_id)),
  ]);
  const noteByOffer = new Map(notes.map((n) => [n.offer_id, n]));
  return offers.flatMap((row) => {
    const invoice = invoices.get(row.invoice_id);
    return invoice
      ? [{ row, invoice, view: view(row, invoice, noteByOffer.get(row.id), today) }]
      : [];
  });
}

/** `GET /api/v1/discounts` */
export async function buildDiscounts(): Promise<Discounts> {
  const { supabase, orgId, timezone } = await resolveCaller();
  const today = todayInTimezone(timezone);
  const [policy, offers] = await Promise.all([
    loadPolicy(supabase, orgId),
    loadOffers(supabase, orgId, today),
  ]);
  return { today, policy, offers: offers.map((o) => o.view) };
}

/** The signed-in caller, refused unless they hold one of `roles`. */
async function requireRole(roles: readonly string[], message: string): Promise<Caller> {
  const caller = await resolveCaller();
  const { data, error } = await caller.supabase
    .from("org_members")
    .select("role")
    .eq("org_id", caller.orgId)
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !roles.includes(data.role)) throw new ApiError(403, "forbidden", message);
  return caller;
}

/** `PUT /api/v1/discounts/policy` */
export async function savePolicy(body: unknown): Promise<void> {
  const parsed = discountPolicyBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { supabase, orgId, timezone } = await requireRole(
    ["owner", "admin"],
    "Only owners and admins can change the offer.",
  );
  const { error } = await supabase
    .from("discount_policies")
    .upsert({ org_id: orgId, ...parsed.data, updated_at: new Date().toISOString() });
  if (error) throw error;
  // So eligible invoices show the offer now, not after tomorrow's run.
  if (parsed.data.enabled) {
    await createOffers(getAdminSupabase(), orgId, todayInTimezone(timezone), parsed.data);
  }
}

/** The fields a new offer on `invoice` is stored with. */
function offerInsert(orgId: string, invoice: InvoiceRow, policy: DiscountPolicy) {
  const endsOn = addDays(invoice.issue_date, policy.days);
  return {
    org_id: orgId,
    invoice_id: invoice.id,
    percent: policy.percent,
    amount: discountAmount(billed(invoice), policy.percent),
    ends_on: endsOn,
    pay_by: payByDate(endsOn, policy.grace_days),
  };
}

type Grades = Awaited<ReturnType<typeof gradesByAccount>>;

/** Why `invoice` can't carry a new offer today, or null. */
function whyNot(invoice: InvoiceRow, grades: Grades, policy: DiscountPolicy, today: IsoDate) {
  if (!policy.enabled) return "Early payment discounts are switched off in Settings.";
  const account = grades.get(invoice.account_id);
  if (!account) return "This account is archived.";
  return (
    ineligibleReason(
      {
        amount: billed(invoice),
        issue_date: invoice.issue_date,
        status: invoice.status,
        paid: invoice.payments.reduce((sum, p) => sum + Number(p.amount), 0),
        disputed: invoice.disputed_at !== null,
        grade: account.grade,
        oldest_overdue_days: account.oldest_overdue_days,
      },
      policy,
      today,
    ) ??
    (discountAmount(billed(invoice), policy.percent) < 1 ? "The discount would be under ₹1." : null)
  );
}

/** Puts the standing offer on every eligible invoice that has never had one. */
async function createOffers(
  supabase: Supabase,
  orgId: string,
  today: IsoDate,
  policy: DiscountPolicy,
): Promise<number> {
  const [grades, rows, existing] = await Promise.all([
    gradesByAccount(supabase, orgId, today),
    fetchAllPages((from, to) =>
      supabase
        .from("invoices")
        .select(INVOICE_COLUMNS)
        .eq("org_id", orgId)
        .eq("currency", "INR")
        .eq("status", "open")
        .gte("issue_date", addDays(today, -policy.days))
        .order("id")
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      supabase
        .from("invoice_discount_offers")
        .select("invoice_id")
        .eq("org_id", orgId)
        .order("id")
        .range(from, to),
    ),
  ]);
  const offered = new Set(existing.map((o) => o.invoice_id));
  const inserts = (rows as unknown as InvoiceRow[])
    .filter((i) => !offered.has(i.id) && whyNot(i, grades, policy, today) === null)
    .map((i) => offerInsert(orgId, i, policy));
  if (inserts.length === 0) return 0;
  const { error } = await supabase.from("invoice_discount_offers").insert(inserts);
  if (error) throw error;
  return inserts.length;
}

type Contact = { name: string; email: string };

/** The account's first escalation contact who can actually be emailed. */
async function primaryContact(
  supabase: Supabase,
  orgId: string,
  accountId: string,
): Promise<(Contact & { id: string }) | null> {
  const { data, error } = await supabase
    .from("contacts")
    .select("id, name, email")
    .eq("org_id", orgId)
    .eq("account_id", accountId)
    .eq("priority", "P0")
    .eq("is_active", true)
    .eq("channel_email", true)
    .eq("do_not_contact", false)
    .neq("delivery_state", "bounced")
    .order("sort_order")
    .order("id");
  if (error) throw error;
  const found = data.find((c) => c.email);
  return found ? { id: found.id, name: found.name, email: found.email! } : null;
}

/** The offer email for one offer, addressed to `contact`. */
function emailFor(
  offer: OfferView,
  invoice: InvoiceRow,
  orgName: string,
  contact: Contact,
  today: IsoDate,
) {
  return offerEmail({
    orgName,
    contactName: contact.name,
    invoiceNumber: offer.invoice_number,
    invoiceAmount: offer.invoice_amount,
    discount: offer.amount,
    dueDate: invoice.due_date,
    endsOn: offer.ends_on,
    today,
  });
}

/** The org's name, which emails go out under. */
async function orgName(supabase: Supabase, orgId: string): Promise<string> {
  const { data, error } = await supabase.from("orgs").select("name").eq("id", orgId).single();
  if (error) throw error;
  return data.name;
}

/** The invoice and its latest offer, or a 404. */
async function loadOne(supabase: Supabase, orgId: string, invoiceId: string, today: IsoDate) {
  const invoice = (await loadInvoices(supabase, orgId, [invoiceId])).get(invoiceId);
  if (!invoice) throw new ApiError(404, "not_found", "We couldn't find that invoice.");
  const { data: rows, error } = await supabase
    .from("invoice_discount_offers")
    .select("*")
    .eq("org_id", orgId)
    .eq("invoice_id", invoiceId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const row = rows[0];
  if (!row) return { invoice, row: null, offer: null };
  const note = await supabase
    .from("adjustment_notes")
    .select("*")
    .eq("offer_id", row.id)
    .maybeSingle();
  if (note.error) throw note.error;
  return { invoice, row, offer: view(row, invoice, note.data ?? undefined, today) };
}

/** `GET /api/v1/invoices/{id}/offer` */
export async function buildInvoiceOffer(invoiceId: string): Promise<InvoiceOffer> {
  const { supabase, orgId, timezone } = await resolveCaller();
  const today = todayInTimezone(timezone);
  const [policy, { invoice, offer }] = await Promise.all([
    loadPolicy(supabase, orgId),
    loadOne(supabase, orgId, invoiceId, today),
  ]);
  const canReoffer = !offer || offer.state === "withdrawn";
  const ineligible = canReoffer
    ? whyNot(invoice, await gradesByAccount(supabase, orgId, today), policy, today)
    : null;
  let email: InvoiceOffer["email"] = null;
  if (offer && isQuotable(offer.state)) {
    const contact = await primaryContact(supabase, orgId, invoice.account_id);
    if (contact) {
      const name = await orgName(supabase, orgId);
      email = { to: contact.email, ...emailFor(offer, invoice, name, contact, today) };
    }
  }
  return { today, policy, offer, ineligible, email };
}

/** Sends the offer email and records it; `column` stamps which one went. */
async function sendOffer(
  orgId: string,
  offer: OfferView,
  invoice: InvoiceRow,
  column: "sent_at" | "nudged_at",
  today: IsoDate,
) {
  const supabase = getAdminSupabase();
  const contact = await primaryContact(supabase, orgId, invoice.account_id);
  if (!contact) {
    throw new ApiError(422, "no_contact", "Add an email contact for this account first.");
  }
  if ((await emailQuotaRemaining()) < 1) {
    throw new ApiError(429, "quota", "This month's email quota is used up.");
  }
  const name = await orgName(supabase, orgId);
  const message = emailFor(offer, invoice, name, contact, today);
  // Recorded before sending, so a delivery bounce has a row to attach to.
  const { data: row, error } = await supabase
    .from("email_sends")
    .insert({
      org_id: orgId,
      purpose: "reminder",
      to_email: contact.email,
      subject: message.subject,
      contact_id: contact.id,
      status: "queued",
    })
    .select("id")
    .single();
  if (error) throw error;
  const result = await sendEmail({
    sender: senderHeader(name, getReminderSenderEmail()),
    to: contact.email,
    subject: message.subject,
    textBody: message.textBody,
  }).catch((thrown: unknown) => ({
    ok: false as const,
    error: `The send did not complete and may still have been delivered: ${String(thrown)}`,
  }));
  const recorded = await supabase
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
    .eq("id", row.id);
  if (recorded.error) throw recorded.error;
  if (!result.ok) throw new ApiError(502, "send_failed", "The email didn't go. Please try again.");
  const stamp = new Date().toISOString();
  const stamped = await supabase
    .from("invoice_discount_offers")
    .update(column === "sent_at" ? { sent_at: stamp } : { nudged_at: stamp })
    .eq("id", offer.id);
  if (stamped.error) throw stamped.error;
}

const APPLY_ERRORS: Record<string, string> = {
  late: "The money arrived after the offer ended. Only an owner can allow it.",
  not_earned: "The payments on this invoice don't earn the discount.",
  already_applied: "This offer is already closed.",
  invoice_closed: "This invoice is already closed.",
};

/** `POST /api/v1/invoices/{id}/offer` */
export async function actOnOffer(invoiceId: string, body: unknown): Promise<void> {
  const parsed = offerActionSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const command = parsed.data;
  // Giving money away late is not for members.
  const caller =
    command.action === "allow"
      ? await requireRole(["owner"], "Only an owner can allow a late payment.")
      : await resolveCaller();
  const { supabase, orgId, timezone } = caller;
  const today = todayInTimezone(timezone);
  const { invoice, row, offer } = await loadOne(supabase, orgId, invoiceId, today);
  const admin = getAdminSupabase();

  if (command.action === "create") {
    const policy = await loadPolicy(supabase, orgId);
    const reason =
      offer && offer.state !== "withdrawn"
        ? "This invoice has already had an offer."
        : whyNot(invoice, await gradesByAccount(supabase, orgId, today), policy, today);
    if (reason) throw new ApiError(422, "not_eligible", reason);
    const { error } = await admin
      .from("invoice_discount_offers")
      .insert(offerInsert(orgId, invoice, policy));
    if (error) throw error;
    return;
  }

  if (!offer || !row) throw new ApiError(404, "not_found", "This invoice has no offer.");

  if (command.action === "send") {
    if (!isQuotable(offer.state)) throw new ApiError(409, "closed", "This offer has ended.");
    await sendOffer(orgId, offer, invoice, "sent_at", today);
    return;
  }
  if (command.action === "apply" || command.action === "allow") {
    const { error } = await supabase.rpc("discount_offer_apply", {
      p_offer: offer.id,
      p_allow_late: command.action === "allow",
    });
    if (!error) return;
    const message = APPLY_ERRORS[error.message];
    if (message) throw new ApiError(409, error.message, message);
    throw error;
  }
  const patch =
    command.action === "withdraw"
      ? { status: "withdrawn", withdrawn_on: today }
      : { status: "lapsed", closed_reason: "refused" };
  const allowed =
    command.action === "withdraw"
      ? isQuotable(offer.state) || offer.state === "grace"
      : offer.state === "claimed" || offer.state === "late";
  if (!allowed) throw new ApiError(409, "closed", "This offer has moved on. Refresh and retry.");
  const { error } = await admin
    .from("invoice_discount_offers")
    .update(patch)
    .eq("id", offer.id)
    .eq("status", row.status);
  if (error) throw error;
}

/**
 * What the chase jobs need: which invoices are waiting on a discount decision
 * (don't chase them) and which still have a live offer to quote. Empty on any
 * failure: an offer must never stop a reminder going out.
 */
export async function loadOfferQuotes(
  supabase: Supabase,
  orgId: string,
  today: IsoDate,
  invoiceId?: string,
) {
  const claimed = new Set<string>();
  const quotes = new Map<string, { discount: string; endsOn: string }>();
  try {
    for (const { view: offer } of await loadOffers(supabase, orgId, today, invoiceId)) {
      if (offer.state === "claimed") claimed.add(offer.invoice_id);
      // A part payment ends what the standard sentence promises.
      if (isQuotable(offer.state) && offer.paid === 0) {
        quotes.set(offer.invoice_id, { discount: offer.amount.toFixed(2), endsOn: offer.ends_on });
      }
    }
  } catch (error) {
    console.error(`[discounts] offers skipped for org ${orgId}`, error);
  }
  return { claimed, quotes };
}

/** One org's daily pass: new offers, lapses, then the two-day nudge. */
async function runOrg(supabase: Supabase, orgId: string, today: IsoDate) {
  const policy = await loadPolicy(supabase, orgId);
  const created = policy.enabled ? await createOffers(supabase, orgId, today, policy) : 0;
  let lapsed = 0;
  let nudged = 0;
  const errors: string[] = [];
  for (const { row, invoice, view: offer } of await loadOffers(supabase, orgId, today)) {
    if (row.status !== "open") continue;
    if (offer.state === "lapsed" || offer.state === "late") {
      const { error } = await supabase
        .from("invoice_discount_offers")
        .update({ status: "lapsed" })
        .eq("id", row.id)
        .eq("status", "open");
      if (error) throw error;
      lapsed += 1;
    } else if (
      offer.state === "ending" &&
      offer.paid === 0 &&
      !row.nudged_at &&
      policy.enabled &&
      policy.remind &&
      invoice.status === "open" &&
      !invoice.disputed_at &&
      !invoice.accounts.paused_at &&
      !invoice.accounts.archived_at
    ) {
      try {
        await sendOffer(orgId, offer, invoice, "nudged_at", today);
        nudged += 1;
      } catch (error) {
        // No contact, no quota, or a refused send: the next run tries again.
        console.warn(`[discounts] nudge ${offer.invoice_number}`, error);
        if (!(error instanceof ApiError)) errors.push(offer.invoice_number);
      }
    }
  }
  return { created, lapsed, nudged, errors };
}

/** The daily job. One org failing doesn't stop the others. */
export async function runDiscounts(now: Date = new Date()) {
  const supabase = getAdminSupabase();
  const result = { created: 0, lapsed: 0, nudged: 0, errors: [] as string[] };
  const orgs = await fetchAllPages((from, to) =>
    supabase.from("orgs").select("id, timezone").order("id").range(from, to),
  );
  for (const org of orgs) {
    try {
      const run = await runOrg(supabase, org.id, todayInTimezone(org.timezone, now));
      result.created += run.created;
      result.lapsed += run.lapsed;
      result.nudged += run.nudged;
      result.errors.push(...run.errors);
    } catch (error) {
      console.error(`[discounts] org ${org.id}`, error);
      result.errors.push(`org ${org.id}`);
    }
  }
  return result;
}
