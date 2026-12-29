/**
 * The arithmetic and dates of credit and debit notes, shared by the form's
 * preview and the sample data. The database works the figures out again when a
 * note is saved; this never decides what is stored.
 */

import { formatShortDate } from "@/lib/format";

export const NOTE_KINDS = ["credit", "debit"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const SUPPLIES = ["intra", "inter"] as const;
export type Supply = (typeof SUPPLIES)[number];

export const GST_RATES = [0, 5, 12, 18, 28, 40] as const;

export const REASONS: Record<NoteKind, readonly string[]> = {
  credit: [
    "Scope reduced / deficient service",
    "Goods returned",
    "Over-billing",
    "Post-sale discount",
    "Settlement",
  ],
  debit: ["Under-billing", "Extra scope", "Interest billed"],
};

export type NoteLine = { description: string; value: number; rate: number };

const paise = (rupees: number) => Math.round(rupees * 100);

/** Taxable value and tax for some lines, in rupees, rounded line by line. */
export function noteTotals(lines: readonly NoteLine[], supply: Supply) {
  let taxable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  for (const line of lines) {
    const value = paise(line.value) || 0;
    const tax = Math.round((value * line.rate) / 100);
    taxable += value;
    if (supply === "intra") {
      cgst += Math.round(tax / 2);
      sgst += Math.round(tax / 2);
    } else igst += tax;
  }
  return {
    taxable: taxable / 100,
    cgst: cgst / 100,
    sgst: sgst / 100,
    igst: igst / 100,
    total: (taxable + cgst + sgst + igst) / 100,
  };
}

/** Last day a tax credit note can be declared: 30 November after the supply's financial year. */
export function gstDeadline(invoiceDate: string): string {
  const year = Number(invoiceDate.slice(0, 4));
  return `${Number(invoiceDate.slice(5, 7)) >= 4 ? year + 1 : year}-11-30`;
}

export type LedgerEntry = {
  date: string;
  entry: string;
  detail: string;
  change: number;
  open: number;
};

/** Every entry that changed what is owed on one invoice, oldest first. */
export function ledger(
  invoice: { number: string; amount: number; issue_date: string; due_date: string },
  notes: readonly {
    kind: NoteKind;
    number: string;
    note_date: string;
    reason: string;
    total: number;
  }[],
  payments: readonly { amount: number; paid_on: string; reference: string | null }[],
): LedgerEntry[] {
  const changes = [
    ...notes.map((n) => ({
      date: n.note_date,
      entry: `${n.kind === "credit" ? "Credit" : "Debit"} note ${n.number}`,
      detail: n.reason,
      change: n.kind === "credit" ? -n.total : n.total,
    })),
    ...payments.map((p) => ({
      date: p.paid_on,
      entry: "Payment",
      detail: p.reference ?? "",
      change: -p.amount,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  let open = 0;
  return [
    {
      date: invoice.issue_date,
      entry: `Invoice ${invoice.number}`,
      detail: `due ${formatShortDate(invoice.due_date)}`,
      change: invoice.amount,
    },
    ...changes,
  ].map((row) => {
    open = (paise(open) + paise(row.change)) / 100;
    return { ...row, open };
  });
}
