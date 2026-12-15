/**
 * Zoho Books list replies → a batch for `zoho_apply_batch`.
 *
 * Zoho sends money as JSON numbers (e.g. `40.6`) and timestamps with an offset
 * that has no colon (`2026-11-18T02:02:51+0530`). Both are normalised here.
 */
import { z } from "zod";

import type { ZohoAccount, ZohoInvoice } from "./batch";

/** Zoho's list fields we use; everything else is ignored. */
const contactSchema = z.object({
  contact_id: z.coerce.string(),
  contact_name: z.string().optional().default(""),
  company_name: z.string().optional().default(""),
  contact_type: z.string().optional().default(""),
  first_name: z.string().optional().default(""),
  last_name: z.string().optional().default(""),
  email: z.string().optional().default(""),
  phone: z.string().optional().default(""),
  mobile: z.string().optional().default(""),
  payment_terms: z.union([z.number(), z.string()]).optional(),
  last_modified_time: z.string().optional().default(""),
});

const invoiceSchema = z.object({
  invoice_id: z.coerce.string(),
  customer_id: z.coerce.string(),
  customer_name: z.string().optional().default(""),
  invoice_number: z.string(),
  status: z.string(),
  date: z.string(),
  due_date: z.string().optional().default(""),
  total: z.union([z.number(), z.string()]),
  balance: z.union([z.number(), z.string()]),
  currency_code: z.string().optional().default("INR"),
  email: z.string().optional().default(""),
  last_payment_date: z.string().optional().default(""),
  last_modified_time: z.string().optional().default(""),
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A Zoho amount as a two-decimal string, or null if it isn't a number. */
export function money(value: number | string | undefined): string | null {
  const n = typeof value === "string" ? Number(value.replace(/,/g, "")) : value;
  if (n === undefined || !Number.isFinite(n)) return null;
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** Zoho's `2026-11-18T02:02:51+0530` → a Date, or null. */
export function parseZohoTime(value: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?([+-])(\d{2}):?(\d{2})$/.exec(
    value.trim(),
  );
  if (!m) return null;
  const date = new Date(`${m[1]}${m[2]}${m[3]}:${m[4]}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A Date as Zoho's filter format, in UTC: `2026-11-18T02:02:51+0000`. */
export function toZohoTime(date: Date): string {
  return `${date.toISOString().slice(0, 19)}+0000`;
}

/** The later of two ISO timestamps, either possibly null. */
export function laterOf(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export type ContactsPage = { accounts: ZohoAccount[]; ignored: number; newest: string | null };

/**
 * Customers from a contacts page. Vendors are ignored: they are who the
 * business pays, not who pays it.
 */
export function mapContacts(items: unknown[]): ContactsPage {
  const accounts: ZohoAccount[] = [];
  let ignored = 0;
  let newest: string | null = null;
  for (const raw of items) {
    const parsed = contactSchema.safeParse(raw);
    if (!parsed.success) {
      ignored += 1;
      continue;
    }
    const c = parsed.data;
    const modified = parseZohoTime(c.last_modified_time);
    if (modified) newest = laterOf(newest, modified.toISOString());
    if (c.contact_type && c.contact_type !== "customer") {
      ignored += 1;
      continue;
    }
    const name = (c.contact_name || c.company_name).trim();
    if (!name) {
      ignored += 1;
      continue;
    }
    const terms = Number(c.payment_terms);
    const person = `${c.first_name} ${c.last_name}`.trim();
    accounts.push({
      source_ref: c.contact_id,
      name,
      email: c.email.trim() || undefined,
      phone: (c.mobile || c.phone).trim() || undefined,
      contact_person: person || undefined,
      term_days: Number.isInteger(terms) && terms > 0 ? terms : undefined,
    });
  }
  return { accounts, ignored, newest };
}

export type InvoicesPage = {
  invoices: ZohoInvoice[];
  ignored: number;
  newest: string | null;
  ids: string[];
  /** Rows with no usable invoice id: a read with any can't tell what was deleted. */
  unidentified: number;
};

/** The invoice id of a row that otherwise failed to parse, if it has one. */
function rawInvoiceId(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = (raw as { invoice_id?: unknown }).invoice_id;
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

/**
 * Invoices from an invoices page, with what Zoho says is settled (total −
 * balance: payments, credits applied and write-offs). Drafts are passed on
 * with their status so the database can skip them, and so a reconcile still
 * sees their ids.
 */
export function mapInvoices(items: unknown[]): InvoicesPage {
  const invoices: ZohoInvoice[] = [];
  const ids: string[] = [];
  let ignored = 0;
  let unidentified = 0;
  let newest: string | null = null;
  for (const raw of items) {
    const parsed = invoiceSchema.safeParse(raw);
    if (!parsed.success) {
      ignored += 1;
      // Still there in Zoho, even if we can't read the rest of it.
      const id = rawInvoiceId(raw);
      if (id) ids.push(id);
      else unidentified += 1;
      continue;
    }
    const inv = parsed.data;
    ids.push(inv.invoice_id);
    const modified = parseZohoTime(inv.last_modified_time);
    if (modified) newest = laterOf(newest, modified.toISOString());

    const total = money(inv.total);
    const balance = money(inv.balance);
    if (total === null || balance === null || !ISO_DATE.test(inv.date)) {
      ignored += 1;
      continue;
    }
    const settled = Math.max(0, Math.round((Number(total) - Number(balance)) * 100) / 100);
    invoices.push({
      source_ref: inv.invoice_id,
      customer_ref: inv.customer_id,
      customer_name: inv.customer_name,
      email: inv.email.trim() || undefined,
      invoice_number: inv.invoice_number,
      issue_date: inv.date,
      due_date: ISO_DATE.test(inv.due_date) ? inv.due_date : inv.date,
      amount: total,
      currency: inv.currency_code.toUpperCase(),
      settled: settled.toFixed(2),
      last_payment_date: ISO_DATE.test(inv.last_payment_date) ? inv.last_payment_date : undefined,
      status: inv.status,
    });
  }
  return { invoices, ignored, newest, ids, unidentified };
}

const organizationSchema = z.object({
  organization_id: z.coerce.string(),
  name: z.string(),
  currency_code: z.string().optional().default("INR"),
  is_default_org: z.boolean().optional(),
});

export type ZohoOrganization = z.infer<typeof organizationSchema>;

/** The Books organisations a login can see. */
export function mapOrganizations(reply: Record<string, unknown>): ZohoOrganization[] {
  const list = Array.isArray(reply["organizations"]) ? reply["organizations"] : [];
  return list.flatMap((raw) => {
    const parsed = organizationSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

const bankAccountSchema = z.object({
  account_id: z.coerce.string(),
  account_name: z.string(),
  account_type: z.string().optional().default(""),
  currency_code: z.string().optional().default(""),
  is_active: z.boolean().optional().default(true),
});

export type ZohoBankAccount = z.infer<typeof bankAccountSchema>;

/** The account types payments can be deposited to. `/bankaccounts` also lists credit cards. */
const DEPOSIT_ACCOUNT_TYPES = new Set(["bank", "cash"]);

/** Active bank and cash accounts, for the "deposit to" choice. */
export function mapBankAccounts(reply: Record<string, unknown>): ZohoBankAccount[] {
  const list = Array.isArray(reply["bankaccounts"]) ? reply["bankaccounts"] : [];
  return list.flatMap((raw) => {
    const parsed = bankAccountSchema.safeParse(raw);
    return parsed.success &&
      parsed.data.is_active &&
      DEPOSIT_ACCOUNT_TYPES.has(parsed.data.account_type.toLowerCase())
      ? [parsed.data]
      : [];
  });
}
