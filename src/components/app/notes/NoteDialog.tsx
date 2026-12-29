import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { useRefreshNotes } from "@/components/app/notes/useNoteAction";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatINR, formatShortDate } from "@/lib/format";
import {
  GST_RATES,
  gstDeadline,
  noteTotals,
  REASONS,
  type NoteKind,
  type Supply,
} from "@/lib/notes/rules";
import { featureErrorMessage } from "@/lib/services/feature-api";
import { saveNote, type NoteInvoice } from "@/lib/services/notes";

const money = (n: number) => formatINR(n.toFixed(2));
const LABEL = "block text-xs font-semibold uppercase text-fg-muted";

type Draft = { description: string; value: string; rate: number };
const blank = (): Draft => ({ description: "", value: "", rate: 18 });

/** The form for a new credit or debit note, showing what it does to the balance. */
export function NoteDialog({
  kind,
  invoices,
  invoiceId,
  today,
  canApprove,
  onClose,
}: {
  kind: NoteKind;
  invoices: NoteInvoice[];
  /** Set when the form is opened from one invoice. */
  invoiceId?: string;
  today: string;
  canApprove: boolean;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(invoiceId ?? "");
  const [reason, setReason] = useState(REASONS[kind][0]!);
  const [date, setDate] = useState(today);
  const [supply, setSupply] = useState<Supply>("intra");
  const [drafts, setDrafts] = useState<Draft[]>([blank()]);
  const refresh = useRefreshNotes();
  const save = useMutation({
    mutationFn: saveNote,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const invoice = invoices.find((i) => i.id === picked);
  // Past the deadline a credit note can only be commercial: no tax.
  const closed = kind === "credit" && !!invoice && date > gstDeadline(invoice.issue_date);
  const lines = drafts.map((d) => ({
    description: d.description.trim(),
    value: Number(d.value) || 0,
    rate: closed ? 0 : d.rate,
  }));
  const totals = noteTotals(lines, supply);
  const tooMuch = kind === "credit" && !!invoice && totals.total > invoice.creditable;
  const ready =
    !!invoice && !tooMuch && lines.every((l) => l.description && l.value > 0) && date <= today;
  const after = invoice ? invoice.open + (kind === "credit" ? -totals.total : totals.total) : 0;
  const name = kind === "credit" ? "credit note" : "debit note";

  const submit = (issue: boolean) =>
    save.mutate({
      invoice_id: picked,
      kind,
      note_date: date,
      reason,
      lines,
      supply,
      issue,
    });
  const edit = (index: number, patch: Partial<Draft>) =>
    setDrafts((all) => all.map((d, i) => (i === index ? { ...d, ...patch } : d)));

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-h-[90vh] max-w-2xl overflow-y-auto bg-card">
        <DialogTitle className="text-section font-bold text-fg">
          New {name}
          {invoice ? ` against ${invoice.number}` : ""}
        </DialogTitle>
        <DialogDescription className="text-prose text-fg-soft">
          {invoice
            ? `${invoice.account_name} · invoice ${money(invoice.amount)}, open ${money(invoice.open)}`
            : "Pick the invoice this note belongs to."}
        </DialogDescription>

        {!invoiceId ? (
          <label className="space-y-1">
            <span className={LABEL}>Invoice</span>
            <select className="field" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Choose an invoice</option>
              {invoices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.number} · {i.account_name} · {money(i.amount)}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-[1.8fr_1.2fr_1fr]">
          <label className="space-y-1">
            <span className={LABEL}>Reason</span>
            <select className="field" value={reason} onChange={(e) => setReason(e.target.value)}>
              {REASONS[kind].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className={LABEL}>Note date</span>
            <input
              type="date"
              className="field"
              value={date}
              min={invoice?.issue_date}
              max={today}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={LABEL}>Tax type</span>
            <select
              className="field"
              value={supply}
              onChange={(e) => setSupply(e.target.value as Supply)}
            >
              <option value="intra">CGST + SGST</option>
              <option value="inter">IGST</option>
            </select>
          </label>
        </div>

        <div className="space-y-2">
          <span className={LABEL}>Lines</span>
          {drafts.map((d, i) => (
            <div
              key={i}
              className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem_auto]"
            >
              <input
                className="field"
                aria-label={`Line ${i + 1} description`}
                placeholder="What it is for"
                maxLength={200}
                value={d.description}
                onChange={(e) => edit(i, { description: e.target.value })}
              />
              <input
                className="field text-right"
                aria-label={`Line ${i + 1} value before GST`}
                placeholder="Value"
                inputMode="decimal"
                value={d.value}
                onChange={(e) => edit(i, { value: e.target.value.replace(/[^\d.]/g, "") })}
              />
              <select
                className="field"
                aria-label={`Line ${i + 1} GST rate`}
                value={closed ? 0 : d.rate}
                disabled={closed}
                onChange={(e) => edit(i, { rate: Number(e.target.value) })}
              >
                {GST_RATES.map((r) => (
                  <option key={r} value={r}>
                    GST {r}%
                  </option>
                ))}
              </select>
              {drafts.length > 1 ? (
                <AppButton
                  variant="text"
                  onClick={() => setDrafts((all) => all.filter((_, n) => n !== i))}
                >
                  Remove
                </AppButton>
              ) : null}
            </div>
          ))}
          {drafts.length < 20 ? (
            <AppButton variant="text" onClick={() => setDrafts((all) => [...all, blank()])}>
              + Add line
            </AppButton>
          ) : null}
        </div>

        <dl className="space-y-2 rounded-card border border-hairline p-4 text-body">
          {(
            [
              ["Value", totals.taxable],
              ...(supply === "intra"
                ? [
                    ["CGST", totals.cgst],
                    ["SGST", totals.sgst],
                  ]
                : [["IGST", totals.igst]]),
              ["Note total", totals.total],
            ] as [string, number][]
          ).map(([label, value]) => (
            <div key={label} className="flex justify-between">
              <dt className="text-fg-soft">{label}</dt>
              <dd className="tnum font-semibold text-fg">{money(value)}</dd>
            </div>
          ))}
          {invoice ? (
            <div className="flex justify-between border-t border-hairline pt-2">
              <dt className="font-bold text-fg">
                {after < 0 ? "Owed back to the client" : "Open after this note"}
              </dt>
              <dd className="tnum font-bold text-fg">{money(Math.abs(after))}</dd>
            </div>
          ) : null}
        </dl>

        {tooMuch ? (
          <p role="alert" className="text-prose text-danger">
            Credit notes on this invoice can take {money(invoice.creditable)} more.
          </p>
        ) : null}
        {kind === "credit" && invoice ? (
          <p
            className={`rounded-lg px-3 py-2 text-prose ${closed ? "bg-warn-tint text-warn" : "bg-accent-tint text-accent"}`}
          >
            {closed
              ? `The GST window closed on ${formatShortDate(gstDeadline(invoice.issue_date))}, so this is a commercial credit note without tax.`
              : `Inside the GST window: declare by ${formatShortDate(gstDeadline(invoice.issue_date))}, or your annual return date if earlier.`}
          </p>
        ) : null}
        {save.isError ? (
          <p role="alert" className="text-prose text-danger">
            {featureErrorMessage(save.error, "Couldn't save that note. Please try again.")}
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2">
          <AppButton
            variant="secondary"
            disabled={!ready || save.isPending}
            onClick={() => submit(false)}
          >
            Save draft
          </AppButton>
          {canApprove ? (
            <AppButton loading={save.isPending} disabled={!ready} onClick={() => submit(true)}>
              Issue {name}
            </AppButton>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
