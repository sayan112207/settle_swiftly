import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { BooksBadge, ResponseBadge } from "@/components/app/notes/badges";
import { useNoteAction } from "@/components/app/notes/useNoteAction";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatINR, formatShortDate } from "@/lib/format";
import { featureErrorMessage } from "@/lib/services/feature-api";
import type { NoteView } from "@/lib/services/notes";

const money = (n: number) => formatINR(n.toFixed(2));

/** One note and whatever can be done with it next. */
export function NoteDetailDialog({
  note,
  canApprove,
  onClose,
}: {
  note: NoteView;
  canApprove: boolean;
  onClose: () => void;
}) {
  const act = useNoteAction(note.id);
  const [reference, setReference] = useState("");
  const pending = note.status === "draft" || note.status === "approved";
  const out = note.status === "issued" || note.status === "sent";
  const held = note.recipient_status === "rejected" && !note.rejection_kept;
  const title = `${note.kind === "credit" ? "Credit" : "Debit"} note ${note.number}`;

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-h-[90vh] max-w-lg overflow-y-auto bg-card">
        <DialogTitle className="text-section font-bold text-fg">{title}</DialogTitle>
        <DialogDescription className="text-prose text-fg-soft">
          {note.account_name} · against {note.invoice_number} · {formatShortDate(note.note_date)} ·{" "}
          {note.reason}
        </DialogDescription>
        <div className="flex gap-2">
          <BooksBadge note={note} />
          {out ? <ResponseBadge note={note} /> : null}
        </div>

        <dl className="space-y-2 rounded-card border border-hairline p-4 text-body">
          {note.lines.map((line, i) => (
            <div key={i} className="flex justify-between gap-4">
              <dt className="text-fg-soft">
                {line.description} · GST {line.rate}%
              </dt>
              <dd className="tnum text-fg">{money(line.value)}</dd>
            </div>
          ))}
          <div className="flex justify-between">
            <dt className="text-fg-soft">{note.supply === "intra" ? "CGST + SGST" : "IGST"}</dt>
            <dd className="tnum text-fg">{money(note.cgst + note.sgst + note.igst)}</dd>
          </div>
          <div className="flex justify-between border-t border-hairline pt-2">
            <dt className="font-bold text-fg">Total</dt>
            <dd className="tnum font-bold text-fg">{money(note.total)}</dd>
          </div>
        </dl>

        {out && held ? (
          <p className="rounded-lg bg-danger-tint px-3 py-2 text-prose text-danger">
            The client rejected this note. The balance stays as it is until you keep the note or
            reverse it.
          </p>
        ) : null}
        {!canApprove ? (
          <p className="text-prose text-fg-soft">Only owners and admins can act on this note.</p>
        ) : null}
        {act.isError ? (
          <p role="alert" className="text-prose text-danger">
            {featureErrorMessage(act.error, "Couldn't do that. Please try again.")}
          </p>
        ) : null}

        {canApprove && out ? (
          <>
            <label className="space-y-1">
              <span className="block text-xs font-semibold uppercase text-fg-muted">
                Client's response in their GST portal
              </span>
              <select
                className="field"
                value={note.recipient_status}
                disabled={act.isPending}
                onChange={(e) =>
                  act.mutate({ action: e.target.value as NoteView["recipient_status"] })
                }
              >
                <option value="pending">Pending</option>
                <option value="accepted">Accepted</option>
                <option value="rejected">Rejected</option>
              </select>
            </label>
            {note.books_ref ? (
              <p className="text-prose text-fg-soft">In your books as {note.books_ref}.</p>
            ) : !held ? (
              <div className="flex gap-2">
                <input
                  className="field"
                  aria-label="Number in your books"
                  placeholder="Number in Tally or Zoho"
                  maxLength={60}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
                <AppButton
                  variant="secondary"
                  className="shrink-0 whitespace-nowrap"
                  disabled={!reference.trim() || act.isPending}
                  onClick={() => act.mutate({ action: "booked", reference: reference.trim() })}
                >
                  Mark in books
                </AppButton>
              </div>
            ) : null}
          </>
        ) : null}

        {canApprove ? (
          <div className="flex flex-wrap justify-end gap-2">
            {pending && !note.from_discount ? (
              <AppButton variant="secondary" onClick={() => act.mutate({ action: "cancel" })}>
                Cancel note
              </AppButton>
            ) : null}
            {note.status === "draft" && note.from_discount ? (
              <AppButton
                variant="secondary"
                onClick={() =>
                  act.mutate({
                    action: "supply",
                    supply: note.supply === "intra" ? "inter" : "intra",
                  })
                }
              >
                Change to {note.supply === "intra" ? "IGST" : "CGST + SGST"}
              </AppButton>
            ) : null}
            {note.status === "draft" ? (
              <AppButton variant="secondary" onClick={() => act.mutate({ action: "approve" })}>
                Approve
              </AppButton>
            ) : null}
            {pending ? (
              <AppButton loading={act.isPending} onClick={() => act.mutate({ action: "issue" })}>
                Issue
              </AppButton>
            ) : null}
            {out && !note.reversed ? (
              <AppButton variant="secondary" onClick={() => act.mutate({ action: "reverse" })}>
                Draft a reversal
              </AppButton>
            ) : null}
            {out && held ? (
              <AppButton variant="secondary" onClick={() => act.mutate({ action: "keep" })}>
                Keep the note
              </AppButton>
            ) : null}
            {out ? (
              <AppButton loading={act.isPending} onClick={() => act.mutate({ action: "send" })}>
                {note.status === "sent" ? "Send again" : "Email to client"}
              </AppButton>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
