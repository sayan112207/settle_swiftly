/**
 * The batch the app hands `quickbooks_apply_batch`, and what it answers.
 * Validated on both sides of the call, so a mapping bug fails loudly before
 * the database sees it.
 */
import { z } from "zod";

const money = z.string().regex(/^\d+\.\d{2}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const quickBooksId = z.string().regex(/^\d{1,30}$/);

export const quickBooksAccountSchema = z.object({
  source_ref: quickBooksId,
  name: z.string().min(1).max(500),
  email: z.string().max(320).optional(),
  phone: z.string().max(50).optional(),
  contact_person: z.string().max(200).optional(),
  term_days: z.number().int().positive().max(3650).optional(),
});

export const quickBooksInvoiceSchema = z.object({
  source_ref: quickBooksId,
  customer_ref: quickBooksId,
  customer_name: z.string().max(500),
  email: z.string().max(320).optional(),
  invoice_number: z.string().min(1).max(100),
  issue_date: isoDate,
  due_date: isoDate,
  amount: money,
  currency: z.string().regex(/^[A-Z]{3}$/),
  settled: money,
  // QuickBooks zeroes a voided invoice; `void` tells the database so.
  status: z.enum(["open", "void"]),
});

export const quickBooksPaymentDateSchema = z.object({
  invoice_ref: quickBooksId,
  paid_on: isoDate,
});

const backfillSchema = z.object({
  phase: z.string(),
  page: z.number().int().positive(),
  started: z.string(),
});

const cursorSchema = z.object({
  modified_since: z.string().nullable().optional(),
  // Present means "replace": null marks the first sync done.
  backfill: backfillSchema.nullable().optional(),
});

export const quickBooksBatchSchema = z.object({
  accounts: z.array(quickBooksAccountSchema).optional(),
  invoices: z.array(quickBooksInvoiceSchema).optional(),
  payment_dates: z.array(quickBooksPaymentDateSchema).optional(),
  voided: z.array(quickBooksId).optional(),
  cursors: z
    .object({
      customers: cursorSchema.optional(),
      invoices: cursorSchema.optional(),
      payments: cursorSchema.optional(),
    })
    .optional(),
});

export type QuickBooksAccount = z.infer<typeof quickBooksAccountSchema>;
export type QuickBooksInvoice = z.infer<typeof quickBooksInvoiceSchema>;
export type QuickBooksPaymentDate = z.infer<typeof quickBooksPaymentDateSchema>;
export type QuickBooksBatch = z.infer<typeof quickBooksBatchSchema>;
export type QuickBooksBackfill = z.infer<typeof backfillSchema>;

export type QuickBooksSkip = { kind: string; ref: string | null; reason: string };

export const quickBooksBatchResultSchema = z
  .object({
    accounts_created: z.number(),
    accounts_linked: z.number(),
    accounts_updated: z.number(),
    contacts_created: z.number(),
    invoices_created: z.number(),
    invoices_linked: z.number(),
    invoices_updated: z.number(),
    invoices_voided: z.number(),
    settled_changed: z.number(),
    skipped: z.array(
      z.object({ kind: z.string(), ref: z.string().nullable(), reason: z.string() }),
    ),
  })
  .passthrough();

export type QuickBooksBatchResult = z.infer<typeof quickBooksBatchResultSchema>;
