import { getPublicEnv } from "@/lib/env.public";
import {
  invoiceLedgerSchema,
  notesSchema,
  type InvoiceLedger,
  type NewNote,
  type NoteAction,
  type Notes,
} from "@/lib/schemas/notes";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";
import { sampleLedger, sampleNote, sampleNotes } from "@/lib/services/notes.mocks";

/** Client access to credit and debit notes. */

export type {
  InvoiceLedger,
  NewNote,
  NoteAction,
  NoteInvoice,
  Notes,
  NoteView,
} from "@/lib/schemas/notes";

const SOON = "Credit and debit notes are coming soon.";

export const notesKey = ["notes"] as const;
export const ledgerKey = (invoiceId: string) => ["notes", "ledger", invoiceId] as const;

let store: Notes | null = null;
/** The in-memory stand-in the mock build reads and writes. */
const mock = () => (store ??= sampleNotes(new Date().toISOString().slice(0, 10)));

/** `GET /notes` */
export async function getNotes(): Promise<Notes> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(mock());
  }
  return notesSchema.parse(await featureRequest("/notes", {}, SOON));
}

/** `GET /invoices/{id}/ledger` */
export async function getInvoiceLedger(invoiceId: string): Promise<InvoiceLedger> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(sampleLedger(mock(), invoiceId));
  }
  return invoiceLedgerSchema.parse(await featureRequest(`/invoices/${invoiceId}/ledger`, {}, SOON));
}

/** `POST /notes` */
export async function saveNote(note: NewNote): Promise<void> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    const data = mock();
    const invoice = data.invoices.find((i) => i.id === note.invoice_id);
    if (!invoice) return;
    const taken = data.notes.filter((n) => n.kind === note.kind).length;
    const number = `${note.kind === "credit" ? "CN" : "DN"}-${String(taken + 5).padStart(4, "0")}`;
    const made = sampleNote(invoice, note, number);
    data.notes.unshift(note.issue ? { ...made, status: "issued" } : made);
    return;
  }
  await featureWrite("/notes", "POST", note, SOON);
}

/** The sample data's version of one decision. */
function applyToMock(id: string, command: NoteAction) {
  const note = mock().notes.find((n) => n.id === id);
  if (!note) return;
  if (command.action === "approve") note.status = "approved";
  if (command.action === "issue") note.status = "issued";
  if (command.action === "send") note.status = "sent";
  if (command.action === "cancel") note.status = "cancelled";
  if (command.action === "keep") note.rejection_kept = true;
  if (command.action === "booked") note.books_ref = command.reference;
  if (command.action === "supply") note.supply = command.supply;
  if (
    command.action === "accepted" ||
    command.action === "rejected" ||
    command.action === "pending"
  ) {
    note.recipient_status = command.action;
  }
}

/** `POST /notes/{id}` */
export async function sendNoteAction(id: string, command: NoteAction): Promise<void> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    applyToMock(id, command);
    return;
  }
  await featureWrite(`/notes/${id}`, "POST", command, SOON);
}
