import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { AppSkeleton } from "@/components/app/AppSkeleton";
import { NoteDialog } from "@/components/app/notes/NoteDialog";
import { formatINR, formatShortDate } from "@/lib/format";
import type { NoteKind } from "@/lib/notes/rules";
import { getInvoiceLedger, ledgerKey } from "@/lib/services/notes";

const money = (n: number) => formatINR(n.toFixed(2));

/** Everything that changed what is owed on one invoice, inside its side panel. */
export function InvoiceLedger({ invoiceId }: { invoiceId: string }) {
  const query = useQuery({
    queryKey: ledgerKey(invoiceId),
    queryFn: () => getInvoiceLedger(invoiceId),
    retry: false,
  });
  const [creating, setCreating] = useState<NoteKind | null>(null);
  if (query.isPending) return <AppSkeleton className="h-24 w-full" />;
  // Closed and draft invoices take no notes, so there is nothing to show.
  if (query.isError) return null;
  const { entries, notes, invoice, today, can_approve } = query.data;
  // A discount's draft already counts; other drafts wait until issued.
  const drafts = notes.filter(
    (n) => !n.from_discount && (n.status === "draft" || n.status === "approved"),
  );

  return (
    <section aria-label="Ledger" className="space-y-3">
      <h3 className="text-xs font-semibold uppercase text-gray-600">Ledger</h3>
      <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 text-sm">
        {entries.map((row, i) => (
          <li key={i} className="flex justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <p className="font-semibold text-gray-900">{row.entry}</p>
              <p className="text-xs text-gray-600">
                {formatShortDate(row.date)}
                {row.detail ? ` · ${row.detail}` : ""}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className={`tnum font-semibold ${row.change < 0 ? "text-accent" : ""}`}>
                {row.change < 0 ? "−" : "+"} {money(Math.abs(row.change))}
              </p>
              <p className="tnum text-xs text-gray-600">
                {row.open < 0 ? `${money(-row.open)} owed back` : `${money(row.open)} open`}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {drafts.length > 0 ? (
        <p className="text-sm text-gray-600">
          Not yet on the balance: {drafts.map((n) => `${n.number} (${money(n.total)})`).join(", ")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <AppButton variant="secondary" onClick={() => setCreating("credit")}>
          Add credit note
        </AppButton>
        <AppButton variant="secondary" onClick={() => setCreating("debit")}>
          Add debit note
        </AppButton>
      </div>
      {creating ? (
        <NoteDialog
          kind={creating}
          invoices={[invoice]}
          invoiceId={invoice.id}
          today={today}
          canApprove={can_approve}
          onClose={() => setCreating(null)}
        />
      ) : null}
    </section>
  );
}
