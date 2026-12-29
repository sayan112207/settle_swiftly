/** Sample notes for the mock build. */

import { ledger, noteTotals } from "@/lib/notes/rules";
import type { InvoiceLedger, NewNote, NoteInvoice, Notes, NoteView } from "@/lib/schemas/notes";

const invoice = (
  id: string,
  number: string,
  account_name: string,
  amount: number,
): NoteInvoice => ({
  id,
  number,
  account_name,
  amount,
  open: amount,
  issue_date: "2026-10-18",
  creditable: amount,
});

/** A note on `inv` from what the form sends. */
export function sampleNote(
  inv: NoteInvoice,
  draft: Pick<NewNote, "kind" | "note_date" | "reason" | "lines" | "supply">,
  number: string,
): NoteView {
  return {
    id: `${number}-${inv.id}`,
    ...draft,
    number,
    ...noteTotals(draft.lines, draft.supply),
    status: "draft",
    recipient_status: "pending",
    rejection_kept: false,
    books_ref: null,
    from_discount: false,
    reversed: false,
    invoice_id: inv.id,
    invoice_number: inv.number,
    account_name: inv.account_name,
  };
}

/** Three credit notes and a debit note, in the states the list can show. */
export function sampleNotes(today: string): Notes {
  const invoices = [
    invoice("sample-1042", "INV-1042", "Meridian Industries Pvt Ltd", 460000),
    invoice("sample-2031", "INV-2031", "Nimbus Retail", 64000),
    invoice("sample-1877", "INV-1877", "Sharma Traders", 210000),
  ];
  const make = (i: number, kind: NewNote["kind"], number: string, reason: string, value: number) =>
    sampleNote(
      invoices[i]!,
      {
        kind,
        note_date: today,
        reason,
        lines: [{ description: reason, value, rate: 18 }],
        supply: "intra",
      },
      number,
    );
  // What is owed already counts the issued notes below.
  invoices[0]!.open = 471800;
  invoices[1]!.open = 62820;
  invoices[2]!.open = 163200;
  return {
    today,
    can_approve: true,
    invoices,
    notes: [
      make(0, "credit", "CN-0007", "Scope reduced / deficient service", 20000),
      { ...make(1, "credit", "CN-0006", "Post-sale discount", 1000), status: "issued" },
      {
        ...make(2, "credit", "CN-0005", "Settlement", 39661.02),
        status: "sent",
        recipient_status: "rejected",
      },
      { ...make(0, "debit", "DN-0003", "Extra scope", 10000), status: "issued" },
    ],
  };
}

/** One invoice's ledger out of the sample data. */
export function sampleLedger(data: Notes, invoiceId: string): InvoiceLedger {
  const found =
    data.invoices.find((i) => i.id === invoiceId) ??
    invoice(invoiceId, "INV-1001", "Sample account", 100000);
  const notes = data.notes.filter((n) => n.invoice_id === invoiceId);
  return {
    today: data.today,
    can_approve: data.can_approve,
    invoice: found,
    notes,
    entries: ledger(
      {
        number: found.number,
        amount: found.amount,
        issue_date: found.issue_date,
        due_date: "2026-11-17",
      },
      notes.filter((n) => n.status === "issued" || n.status === "sent"),
      [],
    ),
  };
}
