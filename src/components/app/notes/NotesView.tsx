import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { AppSkeleton } from "@/components/app/AppSkeleton";
import { BooksBadge, ResponseBadge } from "@/components/app/notes/badges";
import { NoteDetailDialog } from "@/components/app/notes/NoteDetailDialog";
import { NoteDialog } from "@/components/app/notes/NoteDialog";
import { formatINR, formatShortDate } from "@/lib/format";
import { gstDeadline, type NoteKind } from "@/lib/notes/rules";
import { featureErrorMessage } from "@/lib/services/feature-api";
import { getNotes, notesKey, type Notes } from "@/lib/services/notes";

const money = (n: number) => formatINR(n.toFixed(2));
const TH = "px-4 py-3 text-left text-xs font-semibold uppercase text-gray-600";

/** The Credit notes and Debit notes tabs of the Invoices page. */
export function NotesView({
  kind,
  creating,
  onCreate,
  onClose,
}: {
  kind: NoteKind;
  /** The kind whose form is open, from the page header. */
  creating: NoteKind | null;
  onCreate: (kind: NoteKind) => void;
  onClose: () => void;
}) {
  const query = useQuery({ queryKey: notesKey, queryFn: getNotes, retry: false });
  const [openId, setOpenId] = useState<string | null>(null);

  if (query.isPending) return <AppSkeleton className="h-64 w-full" />;
  if (query.isError) {
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-white px-4 py-3"
      >
        <p className="text-sm text-gray-900">
          {featureErrorMessage(query.error, "Couldn't load your notes.")}
        </p>
        <AppButton variant="secondary" onClick={() => void query.refetch()}>
          Retry
        </AppButton>
      </div>
    );
  }

  const data = query.data;
  const rows = data.notes.filter((n) => n.kind === kind);
  const open = rows.find((n) => n.id === openId);
  const rejected = data.notes.filter(
    (n) => n.recipient_status === "rejected" && !n.rejection_kept && n.status !== "cancelled",
  );

  return (
    <div className="space-y-4">
      {rejected.length > 0 ? (
        <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-sm text-danger">
          {rejected.map((n) => n.number).join(", ")} rejected by the client. Open it to keep or
          reverse it.
        </p>
      ) : null}
      <Summary kind={kind} data={data} />

      {rows.length === 0 ? (
        <div className="rounded-lg border border-gray-200 bg-white p-8 text-center">
          <p className="text-sm font-semibold text-gray-900">
            No {kind === "credit" ? "credit" : "debit"} notes yet
          </p>
          <p className="mt-1 text-sm text-gray-600">
            {kind === "credit"
              ? "Raise one when a client owes less than you billed."
              : "Raise one when a client owes more than you billed."}
          </p>
          <AppButton className="mt-4" onClick={() => onCreate(kind)}>
            New {kind} note
          </AppButton>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50">
                {["Note", "Date", "Account", "Against", "Reason"].map((h) => (
                  <th key={h} className={TH}>
                    {h}
                  </th>
                ))}
                <th className={`${TH} text-right`}>Amount</th>
                <th className={TH}>Client response</th>
                <th className={TH}>Books</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr
                  key={n.id}
                  onClick={() => setOpenId(n.id)}
                  className="cursor-pointer border-b border-gray-200 hover:bg-gray-50"
                >
                  <td className="px-4 py-3 whitespace-nowrap">
                    <button type="button" className="font-semibold text-green-700">
                      {n.number}
                    </button>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatShortDate(n.note_date)}</td>
                  <td className="px-4 py-3 font-semibold text-gray-900">{n.account_name}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{n.invoice_number}</td>
                  <td className="px-4 py-3">{n.reason}</td>
                  <td className="tnum px-4 py-3 text-right font-semibold">{money(n.total)}</td>
                  <td className="px-4 py-3">
                    <ResponseBadge note={n} />
                  </td>
                  <td className="px-4 py-3">
                    <BooksBadge note={n} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open ? (
        <NoteDetailDialog
          note={open}
          canApprove={data.can_approve}
          onClose={() => setOpenId(null)}
        />
      ) : null}
      {creating ? (
        <NoteDialog
          kind={creating}
          invoices={data.invoices}
          today={data.today}
          canApprove={data.can_approve}
          onClose={onClose}
        />
      ) : null}
    </div>
  );
}

/** This year's total, what waits on the client, and the GST date. */
function Summary({ kind, data }: { kind: NoteKind; data: Notes }) {
  const year = Number(data.today.slice(0, 4)) - (Number(data.today.slice(5, 7)) >= 4 ? 0 : 1);
  const issued = data.notes.filter(
    (n) =>
      n.kind === kind &&
      (n.status === "issued" || n.status === "sent") &&
      n.note_date >= `${year}-04-01`,
  );
  const waiting = issued.filter((n) => n.recipient_status === "pending").length;
  const cards = [
    {
      label: kind === "credit" ? "Credited this year" : "Debited this year",
      value: money(issued.reduce((sum, n) => sum + n.total, 0)),
      note: `${issued.length} ${issued.length === 1 ? "note" : "notes"} issued`,
    },
    { label: "Waiting on client", value: String(waiting), note: "no response recorded" },
    kind === "credit"
      ? {
          label: "GST deadline",
          value: formatShortDate(gstDeadline(`${year}-04-01`)),
          note: `for FY ${year}-${String(year + 1).slice(2)} supplies`,
        }
      : {
          label: "Drafts",
          value: String(data.notes.filter((n) => n.kind === kind && n.status === "draft").length),
          note: "not yet on the balance",
        },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {cards.map((c) => (
        <div key={c.label} className="rounded-lg border border-gray-200 bg-white px-4 py-3">
          <p className="text-xs font-semibold uppercase text-gray-600">{c.label}</p>
          <p className="tnum mt-1 text-2xl font-bold text-gray-900">{c.value}</p>
          <p className="text-xs text-gray-600">{c.note}</p>
        </div>
      ))}
    </div>
  );
}
