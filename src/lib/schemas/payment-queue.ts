import { z } from "zod";

/**
 * Payloads of `GET /api/v1/payments/queue` (PRD 05). Money is integer paise.
 * Served by `payment-queue.server.ts`.
 */

const paise = z.number().int().nonnegative();

export const queueStatuses = ["confident", "review", "unmatched", "applied", "on_account"] as const;

const allocation = z.object({ invoice_id: z.string(), amount_paise: paise, tds_paise: paise });

export const openInvoiceSchema = z.object({
  invoice_id: z.string(),
  account_id: z.string(),
  number: z.string(),
  due_date: z.string(),
  /** What is still owed: invoice + debit notes − credit notes − cash − TDS − waivers. */
  open_paise: paise,
});

export const moneyEventSchema = z.object({
  id: z.string(),
  account_id: z.string().nullable(),
  account_name: z.string().nullable(),
  amount_paise: paise,
  /** Cash already on invoices; the rest is still to be decided. */
  applied_paise: paise,
  received_on: z.string(),
  method: z.string(),
  utr: z.string(),
  narration: z.string(),
  status: z.enum(queueStatuses),
  /** Plain words saying why it is in this tab. Never a score. */
  reason: z.string(),
  suggested: z.array(allocation),
  applied: z.array(allocation),
  /** Already posted to Tally or Zoho, so a reversal must be repeated there. */
  in_books: z.boolean(),
});

export const paymentQueueSchema = z.object({
  events: z.array(moneyEventSchema),
  invoices: z.array(openInvoiceSchema),
  accounts: z.array(z.object({ account_id: z.string(), name: z.string() })),
});

export type Allocation = z.infer<typeof allocation>;
export type OpenInvoice = z.infer<typeof openInvoiceSchema>;
export type MoneyEvent = z.infer<typeof moneyEventSchema>;
export type PaymentQueue = z.infer<typeof paymentQueueSchema>;
export type QueueStatus = (typeof queueStatuses)[number];
