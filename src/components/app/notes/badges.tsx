import type { NoteView } from "@/lib/services/notes";

const PILL = "rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap";
const GOOD = "bg-accent-tint text-accent";
const WAIT = "bg-warn-tint text-warn";
const BAD = "bg-danger-tint text-danger";
const QUIET = "bg-alt text-fg-muted";

/** What the client has said, once they have the note. */
export function ResponseBadge({ note }: { note: NoteView }) {
  if (note.status !== "issued" && note.status !== "sent") {
    return <span className="text-fg-muted">—</span>;
  }
  const [label, tone] = {
    pending: ["Pending", WAIT],
    accepted: ["Accepted", GOOD],
    rejected: ["Rejected", BAD],
  }[note.recipient_status] as [string, string];
  return <span className={`${PILL} ${tone}`}>{label}</span>;
}

/** Where the note stands on its way into the books. */
export function BooksBadge({ note }: { note: NoteView }) {
  const [label, tone] =
    note.status === "cancelled"
      ? ["Cancelled", QUIET]
      : note.status === "draft"
        ? ["To approve", QUIET]
        : note.status === "approved"
          ? ["To issue", QUIET]
          : note.books_ref
            ? ["In books", GOOD]
            : note.recipient_status === "rejected" && !note.rejection_kept
              ? ["On hold", BAD]
              : ["To record", WAIT];
  return <span className={`${PILL} ${tone}`}>{label}</span>;
}
