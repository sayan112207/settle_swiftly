import { z } from "zod";

import { GST_RATES, NOTE_KINDS, SUPPLIES } from "@/lib/notes/rules";

const kind = z.enum(NOTE_KINDS);
const supply = z.enum(SUPPLIES);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const lineSchema = z.object({
  description: z.string().trim().min(1, "Describe each line.").max(200),
  value: z
    .number()
    .positive("Each line needs a value above zero.")
    .max(1e11)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most two decimals."),
  rate: z.number().refine((r) => (GST_RATES as readonly number[]).includes(r), "Pick a GST rate."),
});

/** `POST /notes` */
export const newNoteSchema = z.object({
  invoice_id: z.string().uuid(),
  kind,
  note_date: date,
  reason: z.string().trim().min(1).max(120),
  lines: z.array(lineSchema).min(1).max(20),
  supply,
  /** Issue at once instead of saving a draft; owners and admins only. */
  issue: z.boolean(),
});

/** `POST /notes/{id}` */
export const noteActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum([
      "approve",
      "issue",
      "cancel",
      "reverse",
      "send",
      "pending",
      "accepted",
      "rejected",
      "keep",
    ]),
  }),
  z.object({ action: z.literal("booked"), reference: z.string().trim().min(1).max(60) }),
  z.object({ action: z.literal("supply"), supply }),
]);

export const noteViewSchema = z.object({
  id: z.string(),
  kind,
  number: z.string(),
  note_date: z.string(),
  reason: z.string(),
  lines: z.array(z.object({ description: z.string(), value: z.number(), rate: z.number() })),
  supply,
  taxable: z.number(),
  cgst: z.number(),
  sgst: z.number(),
  igst: z.number(),
  total: z.number(),
  status: z.enum(["draft", "approved", "issued", "sent", "cancelled"]),
  recipient_status: z.enum(["pending", "accepted", "rejected"]),
  rejection_kept: z.boolean(),
  books_ref: z.string().nullable(),
  from_discount: z.boolean(),
  reversed: z.boolean(),
  invoice_id: z.string(),
  invoice_number: z.string(),
  account_name: z.string(),
});

/** An invoice a note can be raised against. */
const noteInvoiceSchema = z.object({
  id: z.string(),
  number: z.string(),
  account_name: z.string(),
  amount: z.number(),
  open: z.number(),
  issue_date: z.string(),
  /** How much of the invoice value credit notes can still take. */
  creditable: z.number(),
});

/** `GET /notes` */
export const notesSchema = z.object({
  today: z.string(),
  can_approve: z.boolean(),
  notes: z.array(noteViewSchema),
  invoices: z.array(noteInvoiceSchema),
});

/** `GET /invoices/{id}/ledger` */
export const invoiceLedgerSchema = z.object({
  today: z.string(),
  can_approve: z.boolean(),
  invoice: noteInvoiceSchema,
  notes: z.array(noteViewSchema),
  entries: z.array(
    z.object({
      date: z.string(),
      entry: z.string(),
      detail: z.string(),
      change: z.number(),
      open: z.number(),
    }),
  ),
});

export type NewNote = z.infer<typeof newNoteSchema>;
export type NoteAction = z.infer<typeof noteActionSchema>;
export type NoteView = z.infer<typeof noteViewSchema>;
export type NoteInvoice = z.infer<typeof noteInvoiceSchema>;
export type Notes = z.infer<typeof notesSchema>;
export type InvoiceLedger = z.infer<typeof invoiceLedgerSchema>;
