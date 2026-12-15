/**
 * The batch `public.tally_apply_batch` accepts: what one sync pass found in
 * Tally, already mapped to our tables. The SQL function trusts this shape, so
 * every batch is parsed with `tallyBatchSchema` before it is sent.
 */

import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d+\.\d{2}$/, "Amounts are decimal strings with two places.");
const ref = z.string().min(1).max(300);

export const tallyBatchAccountSchema = z.object({
  /** Ledger GUID. */
  source_ref: ref,
  name: z.string().trim().min(1).max(200),
  term_days: z.number().int().positive().max(3650).optional(),
  email: z.string().trim().max(254).optional(),
  phone: z.string().trim().max(40).optional(),
});

export const tallyBatchInvoiceSchema = z.object({
  /** `<voucher GUID>#<bill reference>`, or `bill:<party>#<reference>` from the report. */
  source_ref: ref,
  party_name: z.string().trim().min(1).max(200),
  invoice_number: z.string().trim().min(1).max(100),
  amount: money.refine((value) => Number(value) > 0, "Amount must be above zero."),
  issue_date: isoDate,
  due_date: isoDate,
});

export const tallyBatchPaymentSchema = z.object({
  /** `<voucher GUID>#<bill reference>`. */
  source_ref: ref,
  party_name: z.string().trim().min(1).max(200),
  /** The bill the receipt or credit note settles. */
  invoice_number: z.string().trim().min(1).max(100),
  amount: money.refine((value) => Number(value) > 0, "Amount must be above zero."),
  paid_on: isoDate,
  reference: z.string().max(500),
  method: z.enum(["Receipt", "Credit note"]),
  /** Present when the voucher is one we wrote (Phase 2). */
  write_marker: z.string().uuid().optional(),
});

export const tallyBatchSchema = z.object({
  accounts: z.array(tallyBatchAccountSchema).default([]),
  invoices: z.array(tallyBatchInvoiceSchema).default([]),
  payments: z.array(tallyBatchPaymentSchema).default([]),
  /** Voucher GUIDs deleted or cancelled in Tally. */
  voided: z.array(ref).default([]),
  /**
   * Voucher GUIDs whose every current bill is in `invoices` or `payments`:
   * bills we stored for them that aren't in this batch were removed in Tally.
   */
  projected: z.array(ref).default([]),
  /** Highest alteration ids seen, moved only when the whole pass has landed. */
  cursors: z
    .object({
      ledger: z.number().int().nonnegative().optional(),
      voucher: z.number().int().nonnegative().optional(),
    })
    .default({}),
});

export type TallyBatch = z.infer<typeof tallyBatchSchema>;
export type TallyBatchAccount = z.infer<typeof tallyBatchAccountSchema>;
export type TallyBatchInvoice = z.infer<typeof tallyBatchInvoiceSchema>;
export type TallyBatchPayment = z.infer<typeof tallyBatchPaymentSchema>;

/** What `tally_apply_batch` reports back; stored on the sync run. */
export const tallyBatchResultSchema = z.object({
  accounts_created: z.number(),
  accounts_linked: z.number(),
  accounts_updated: z.number(),
  contacts_created: z.number(),
  invoices_created: z.number(),
  invoices_linked: z.number(),
  invoices_updated: z.number(),
  payments_created: z.number(),
  payments_linked: z.number(),
  payments_updated: z.number(),
  invoices_voided: z.number(),
  invoices_restored: z.number(),
  payments_removed: z.number(),
  skipped: z.array(z.object({ kind: z.string(), ref: z.string(), reason: z.string() })),
});

export type TallyBatchResult = z.infer<typeof tallyBatchResultSchema>;

/** Something read from Tally but left out of the batch, with the reason. */
export type TallySkip = { kind: "account" | "invoice" | "payment"; ref: string; reason: string };

/** An empty batch, for merging into. */
export function emptyBatch(): TallyBatch {
  return { accounts: [], invoices: [], payments: [], voided: [], projected: [], cursors: {} };
}
