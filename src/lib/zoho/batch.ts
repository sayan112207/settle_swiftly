/**
 * The batch the app hands `zoho_apply_batch`, and what it answers. Validated
 * on both sides of the call, so a mapping bug fails loudly before the
 * database sees it.
 */
import { z } from "zod";

const money = z.string().regex(/^\d+\.\d{2}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zohoId = z.string().regex(/^\d{1,30}$/);

export const zohoAccountSchema = z.object({
  source_ref: zohoId,
  name: z.string().min(1).max(500),
  email: z.string().max(320).optional(),
  phone: z.string().max(50).optional(),
  contact_person: z.string().max(200).optional(),
  term_days: z.number().int().positive().max(3650).optional(),
});

export const zohoInvoiceSchema = z.object({
  source_ref: zohoId,
  customer_ref: zohoId,
  customer_name: z.string().max(500),
  email: z.string().max(320).optional(),
  invoice_number: z.string().min(1).max(100),
  issue_date: isoDate,
  due_date: isoDate,
  amount: money,
  currency: z.string().regex(/^[A-Z]{3}$/),
  settled: money,
  last_payment_date: isoDate.optional(),
  status: z.string(),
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

export const zohoBatchSchema = z.object({
  accounts: z.array(zohoAccountSchema).optional(),
  invoices: z.array(zohoInvoiceSchema).optional(),
  voided: z.array(zohoId).optional(),
  cursors: z
    .object({ contacts: cursorSchema.optional(), invoices: cursorSchema.optional() })
    .optional(),
});

export type ZohoAccount = z.infer<typeof zohoAccountSchema>;
export type ZohoInvoice = z.infer<typeof zohoInvoiceSchema>;
export type ZohoBatch = z.infer<typeof zohoBatchSchema>;
export type ZohoBackfill = z.infer<typeof backfillSchema>;

export type ZohoSkip = { kind: string; ref: string | null; reason: string };

export const zohoBatchResultSchema = z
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

export type ZohoBatchResult = z.infer<typeof zohoBatchResultSchema>;
