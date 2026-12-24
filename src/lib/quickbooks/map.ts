/**
 * QuickBooks Online query rows → a batch for `quickbooks_apply_batch`.
 *
 * QuickBooks sends money as JSON numbers (`590.5`) and timestamps as ISO 8601
 * with an offset (`2026-11-18T02:02:51-08:00`). References to other records
 * are `{value, name}` objects.
 */
import { z } from "zod";

import type { QuickBooksAccount, QuickBooksInvoice, QuickBooksPaymentDate } from "./batch";

const refSchema = z.object({ value: z.coerce.string(), name: z.string().optional() });
const emailSchema = z.object({ Address: z.string().optional() }).optional();
const phoneSchema = z.object({ FreeFormNumber: z.string().optional() }).optional();
const metaSchema = z
  .object({ CreateTime: z.string().optional(), LastUpdatedTime: z.string().optional() })
  .optional();

const customerSchema = z.object({
  Id: z.coerce.string(),
  DisplayName: z.string().optional().default(""),
  FullyQualifiedName: z.string().optional().default(""),
  CompanyName: z.string().optional().default(""),
  GivenName: z.string().optional().default(""),
  FamilyName: z.string().optional().default(""),
  Job: z.boolean().optional().default(false),
  Active: z.boolean().optional().default(true),
  PrimaryEmailAddr: emailSchema,
  PrimaryPhone: phoneSchema,
  Mobile: phoneSchema,
  SalesTermRef: refSchema.optional(),
  MetaData: metaSchema,
});

const invoiceSchema = z.object({
  Id: z.coerce.string(),
  DocNumber: z.string().optional().default(""),
  TxnDate: z.string(),
  DueDate: z.string().optional().default(""),
  TotalAmt: z.union([z.number(), z.string()]),
  Balance: z.union([z.number(), z.string()]),
  CurrencyRef: refSchema.optional(),
  CustomerRef: refSchema,
  BillEmail: emailSchema,
  MetaData: metaSchema,
});

const linkedTxnSchema = z.object({ TxnId: z.coerce.string(), TxnType: z.string() });
const paymentSchema = z.object({
  Id: z.coerce.string(),
  TxnDate: z.string(),
  PaymentRefNum: z.string().optional(),
  TotalAmt: z.union([z.number(), z.string()]).optional(),
  CustomerRef: refSchema.optional(),
  Line: z
    .array(z.object({ LinkedTxn: z.array(linkedTxnSchema).optional().default([]) }))
    .optional()
    .default([]),
  MetaData: metaSchema,
});

const termSchema = z.object({
  Id: z.coerce.string(),
  DueDays: z.union([z.number(), z.string()]).optional(),
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DIGITS = /^\d{1,30}$/;

/** An amount as a two-decimal string, or null if it isn't a number. */
export function money(value: number | string | undefined): string | null {
  const n = typeof value === "string" ? Number(value.replace(/,/g, "")) : value;
  if (n === undefined || !Number.isFinite(n)) return null;
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** An ISO timestamp from QuickBooks → a Date, or null. */
export function parseQuickBooksTime(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value.trim());
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A Date in the form QuickBooks' query language takes: `2026-11-18T10:02:51+00:00`. */
export function toQuickBooksTime(date: Date): string {
  return `${date.toISOString().slice(0, 19)}+00:00`;
}

/** The later of two ISO timestamps, either possibly null. */
export function laterOf(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** Tracks the newest LastUpdatedTime seen on a page. */
function newestOf(
  current: string | null,
  meta: { LastUpdatedTime?: string | undefined } | undefined,
) {
  const when = parseQuickBooksTime(meta?.LastUpdatedTime);
  return when ? laterOf(current, when.toISOString()) : current;
}

/** Due days for each payment term id, read from QuickBooks' Term list. */
export function mapTerms(items: unknown[]): Map<string, number> {
  const terms = new Map<string, number>();
  for (const raw of items) {
    const parsed = termSchema.safeParse(raw);
    const days = parsed.success ? Number(parsed.data.DueDays) : NaN;
    if (parsed.success && Number.isInteger(days) && days > 0) terms.set(parsed.data.Id, days);
  }
  return terms;
}

export type CustomersPage = {
  accounts: QuickBooksAccount[];
  ignored: number;
  newest: string | null;
  /** Term ids used on this page that `terms` didn't know. */
  unknownTerms: string[];
};

/**
 * Accounts from a customers page. A sub-customer ("job") becomes its own
 * account under QuickBooks' full name, "Parent:Job", which is unique.
 */
export function mapCustomers(items: unknown[], terms: Map<string, number>): CustomersPage {
  const accounts: QuickBooksAccount[] = [];
  const unknownTerms = new Set<string>();
  let ignored = 0;
  let newest: string | null = null;
  for (const raw of items) {
    const parsed = customerSchema.safeParse(raw);
    if (!parsed.success || !DIGITS.test(parsed.data.Id)) {
      ignored += 1;
      continue;
    }
    const c = parsed.data;
    newest = newestOf(newest, c.MetaData);
    if (!c.Active) {
      ignored += 1;
      continue;
    }
    const name = (c.Job ? c.FullyQualifiedName : "") || c.DisplayName || c.CompanyName;
    if (!name.trim()) {
      ignored += 1;
      continue;
    }
    const termId = c.SalesTermRef?.value;
    if (termId && !terms.has(termId)) unknownTerms.add(termId);
    const person = `${c.GivenName} ${c.FamilyName}`.trim();
    accounts.push({
      source_ref: c.Id,
      name: name.trim(),
      email: c.PrimaryEmailAddr?.Address?.trim() || undefined,
      phone: (c.Mobile?.FreeFormNumber || c.PrimaryPhone?.FreeFormNumber || "").trim() || undefined,
      contact_person: person || undefined,
      term_days: termId ? terms.get(termId) : undefined,
    });
  }
  return { accounts, ignored, newest, unknownTerms: [...unknownTerms] };
}

export type InvoicesPage = {
  invoices: QuickBooksInvoice[];
  ignored: number;
  newest: string | null;
  ids: string[];
  /** Rows with no usable id: a read with any can't tell what was deleted. */
  unidentified: number;
};

/** The id of a row that otherwise failed to parse, if it has one. */
function rawId(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = (raw as { Id?: unknown }).Id;
  const text = typeof id === "number" ? String(id) : typeof id === "string" ? id.trim() : "";
  return DIGITS.test(text) ? text : null;
}

/**
 * Invoices from an invoices page, with what QuickBooks says is settled
 * (TotalAmt − Balance: payments, credit memos and anything else applied). A
 * voided invoice shows a zero total, and is passed on as `void`.
 */
export function mapInvoices(items: unknown[], homeCurrency: string): InvoicesPage {
  const invoices: QuickBooksInvoice[] = [];
  const ids: string[] = [];
  let ignored = 0;
  let unidentified = 0;
  let newest: string | null = null;
  for (const raw of items) {
    const parsed = invoiceSchema.safeParse(raw);
    if (!parsed.success || !DIGITS.test(parsed.data.Id)) {
      ignored += 1;
      // Still there in QuickBooks, even if we can't read the rest of it.
      const id = rawId(raw);
      if (id) ids.push(id);
      else unidentified += 1;
      continue;
    }
    const inv = parsed.data;
    ids.push(inv.Id);
    newest = newestOf(newest, inv.MetaData);

    const total = money(inv.TotalAmt);
    const balance = money(inv.Balance);
    if (
      total === null ||
      balance === null ||
      !ISO_DATE.test(inv.TxnDate) ||
      !DIGITS.test(inv.CustomerRef.value)
    ) {
      ignored += 1;
      continue;
    }
    const isVoid = Number(total) <= 0;
    const settled = Math.max(0, Math.round((Number(total) - Number(balance)) * 100) / 100);
    invoices.push({
      source_ref: inv.Id,
      customer_ref: inv.CustomerRef.value,
      customer_name: inv.CustomerRef.name ?? "",
      email: inv.BillEmail?.Address?.trim() || undefined,
      // QuickBooks can leave the number blank (custom numbering off).
      invoice_number: (inv.DocNumber.trim() || `QB-${inv.Id}`).slice(0, 100),
      issue_date: inv.TxnDate,
      due_date: ISO_DATE.test(inv.DueDate) ? inv.DueDate : inv.TxnDate,
      amount: isVoid ? "0.00" : total,
      currency: (inv.CurrencyRef?.value || homeCurrency).toUpperCase(),
      settled: isVoid ? "0.00" : settled.toFixed(2),
      status: isVoid ? "void" : "open",
    });
  }
  return { invoices, ignored, newest, ids, unidentified };
}

export type PaymentsPage = {
  dates: QuickBooksPaymentDate[];
  ignored: number;
  newest: string | null;
};

/** The newest payment date for each invoice the page's payments are applied to. */
export function mapPaymentDates(items: unknown[]): PaymentsPage {
  const byInvoice = new Map<string, string>();
  let ignored = 0;
  let newest: string | null = null;
  for (const raw of items) {
    const parsed = paymentSchema.safeParse(raw);
    if (!parsed.success || !ISO_DATE.test(parsed.data.TxnDate)) {
      ignored += 1;
      continue;
    }
    const p = parsed.data;
    newest = newestOf(newest, p.MetaData);
    for (const line of p.Line) {
      for (const txn of line.LinkedTxn) {
        if (txn.TxnType !== "Invoice" || !DIGITS.test(txn.TxnId)) continue;
        const known = byInvoice.get(txn.TxnId);
        if (!known || known < p.TxnDate) byInvoice.set(txn.TxnId, p.TxnDate);
      }
    }
  }
  return {
    dates: [...byInvoice].map(([invoice_ref, paid_on]) => ({ invoice_ref, paid_on })),
    ignored,
    newest,
  };
}

/** A payment QuickBooks holds, as the write-back looks for it. */
export type QuickBooksPaymentRef = { id: string; reference: string | null; amount: string | null };

/** The id, reference number and amount of each payment in a query result. */
export function mapPaymentRefs(items: unknown[]): QuickBooksPaymentRef[] {
  return items.flatMap((raw) => {
    const parsed = paymentSchema.safeParse(raw);
    if (!parsed.success) return [];
    return [
      {
        id: parsed.data.Id,
        reference: parsed.data.PaymentRefNum?.trim() || null,
        amount: money(parsed.data.TotalAmt),
      },
    ];
  });
}

const companySchema = z.object({
  CompanyName: z.string().optional().default(""),
  LegalName: z.string().optional().default(""),
});

const preferencesSchema = z.object({
  CurrencyPrefs: z
    .object({
      HomeCurrency: refSchema.optional(),
      MultiCurrencyEnabled: z.boolean().optional(),
    })
    .optional(),
});

export type QuickBooksCompany = { name: string; currency: string; multicurrency: boolean };

/**
 * The company's name, home currency and whether multicurrency is on, from the
 * CompanyInfo and Preferences replies. Null when the currency is missing.
 */
export function mapCompany(
  companyReply: Record<string, unknown>,
  preferencesReply: Record<string, unknown>,
): QuickBooksCompany | null {
  const company = companySchema.safeParse(companyReply["CompanyInfo"] ?? {});
  const prefs = preferencesSchema.safeParse(preferencesReply["Preferences"] ?? {});
  const currency = prefs.success ? prefs.data.CurrencyPrefs?.HomeCurrency?.value : undefined;
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) return null;
  const name = company.success ? company.data.CompanyName || company.data.LegalName : "";
  return {
    name,
    currency: currency.toUpperCase(),
    multicurrency: prefs.success
      ? (prefs.data.CurrencyPrefs?.MultiCurrencyEnabled ?? false)
      : false,
  };
}

const accountSchema = z.object({
  Id: z.coerce.string(),
  Name: z.string(),
  FullyQualifiedName: z.string().optional(),
  AccountType: z.string().optional().default(""),
  AccountSubType: z.string().optional().default(""),
  CurrencyRef: refSchema.optional(),
  Active: z.boolean().optional().default(true),
});

export type QuickBooksDepositAccount = {
  id: string;
  name: string;
  type: string;
  currency: string | null;
};

/**
 * Accounts a payment can be deposited to: active Bank accounts and Undeposited
 * Funds, in the home currency (a payment can't land in a foreign one).
 */
export function mapDepositAccounts(
  items: unknown[],
  homeCurrency: string,
): QuickBooksDepositAccount[] {
  return items.flatMap((raw) => {
    const parsed = accountSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.Active || !DIGITS.test(parsed.data.Id)) return [];
    const a = parsed.data;
    const isBank = a.AccountType === "Bank";
    const isUndeposited = a.AccountSubType === "UndepositedFunds";
    const currency = a.CurrencyRef?.value?.toUpperCase() ?? null;
    if (!isBank && !isUndeposited) return [];
    if (currency && currency !== homeCurrency) return [];
    return [{ id: a.Id, name: a.FullyQualifiedName || a.Name, type: a.AccountType, currency }];
  });
}

const paymentMethodSchema = z.object({
  Id: z.coerce.string(),
  Name: z.string(),
  Active: z.boolean().optional().default(true),
});

export type QuickBooksPaymentMethod = { id: string; name: string };

/** Active payment methods (Cash, Check, ACH and the company's own). */
export function mapPaymentMethods(items: unknown[]): QuickBooksPaymentMethod[] {
  return items.flatMap((raw) => {
    const parsed = paymentMethodSchema.safeParse(raw);
    return parsed.success && parsed.data.Active && DIGITS.test(parsed.data.Id)
      ? [{ id: parsed.data.Id, name: parsed.data.Name }]
      : [];
  });
}
