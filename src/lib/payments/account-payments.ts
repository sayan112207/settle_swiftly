import { formatINR } from "@/lib/format";
import type { AccountPayment, AccountPayments, PaymentSource } from "@/lib/schemas/accounts";
import { paymentStatus } from "@/lib/services/accounts-rules";
import { addDays, paiseToMoney, type IsoDate } from "@/lib/services/dashboard-rules";

/**
 * The account page's Payments tab, worked out from rows already loaded.
 * Pure, so it is tested without a database. All money is integer paise.
 *
 * Two kinds of card:
 * - a received payment (a money event): one card however many invoices it
 *   was split across. It can be allocated, reversed or dismissed here.
 * - a payment that came in from the books or an import (no money event):
 *   one card per row, read only.
 *
 * TDS rule (payments spec, Q1): an invoice is credited cash + TDS. TDS is
 * typed in by a person and is never taken out of the cash that arrived.
 */

export type PaymentInput = {
  id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_amount_paise: number;
  amount_paise: number;
  tds_paise: number;
  paid_on: IsoDate;
  method: string | null;
  reference: string | null;
  created_at: string;
  money_event_id: string | null;
};

export type EventInput = {
  id: string;
  amount_paise: number;
  applied_paise: number;
  paid_on: IsoDate;
  method: string | null;
  bank_reference: string | null;
  status: string;
  created_at: string;
};

const SOURCES: readonly PaymentSource[] = ["Bank alert", "Manual", "Statement"];

/** "Added by hand" (typed in from a statement) reads as Manual. */
function sourceOf(method: string | null): PaymentSource {
  return SOURCES.find((s) => s === method) ?? "Manual";
}

/** Integer paise as the API's money string. */
const money = (paise: number) => paiseToMoney(paise);

/** The Payments tab's cards, newest first, with received-in-90-days and unapplied credit. */
export function buildAccountPaymentItems(input: {
  payments: PaymentInput[];
  events: EventInput[];
  /** Payment ids that have reached, or may have reached, the books. */
  inBooks: ReadonlySet<string>;
  tdsRate: number | null;
  today: IsoDate;
}): Pick<AccountPayments, "items"> & {
  stats: Omit<AccountPayments["stats"], "average_delay_days">;
} {
  const { payments, events, inBooks, tdsRate, today } = input;

  // What each invoice has been credited so far, cash + TDS, from every row.
  const settled = new Map<string, number>();
  const gross = new Map<string, number>();
  for (const p of payments) {
    settled.set(p.invoice_id, (settled.get(p.invoice_id) ?? 0) + p.amount_paise + p.tds_paise);
    gross.set(p.invoice_id, p.invoice_amount_paise);
  }
  const balanceOf = (invoiceId: string) =>
    (gross.get(invoiceId) ?? 0) - (settled.get(invoiceId) ?? 0);

  const byEvent = new Map<string, PaymentInput[]>();
  for (const p of payments) {
    if (p.money_event_id)
      byEvent.set(p.money_event_id, [...(byEvent.get(p.money_event_id) ?? []), p]);
  }

  const allocation = (p: PaymentInput) => ({
    invoice_id: p.invoice_id,
    invoice_number: p.invoice_number,
    amount: money(p.amount_paise),
    tds: money(p.tds_paise),
  });

  type Sorted = { item: AccountPayment; date: string; created: string };
  const cards: Sorted[] = [];

  for (const event of events) {
    if (event.status === "dismissed") continue;
    const rows = byEvent.get(event.id) ?? [];
    const left = event.amount_paise - event.applied_paise;
    const numbers = rows.map((r) => r.invoice_number).join(", ");

    let label: string;
    let tone: AccountPayment["status_tone"];
    let action: Pick<AccountPayment, "action_kind" | "action_label">;
    if (left > 0) {
      action = {
        action_kind: "allocate",
        action_label: event.applied_paise > 0 ? "Allocate the rest" : "Allocate",
      };
      if (event.applied_paise > 0) {
        label = `${formatINR(money(left))} not applied yet`;
        tone = "warn";
      } else if (event.status === "on_account") {
        label = "Kept on account";
        tone = "muted";
      } else {
        label = "Not applied yet";
        tone = "danger";
      }
    } else {
      action = { action_kind: "view_split", action_label: "View split" };
      const stillDue = rows.reduce((sum, r) => sum + Math.max(0, balanceOf(r.invoice_id)), 0);
      const only = rows.length === 1 ? rows[0] : undefined;
      if (only && stillDue > 0) {
        const status = paymentStatus(only.invoice_amount_paise, stillDue, tdsRate);
        label = status.label;
        tone = status.tone;
      } else if (stillDue > 0) {
        label = `Part payment · ${formatINR(money(stillDue))} still due`;
        tone = "warn";
      } else {
        label = "Settled in full";
        tone = "muted";
      }
    }

    cards.push({
      date: event.paid_on,
      created: event.created_at,
      item: {
        payment_id: event.id,
        event_id: event.id,
        unapplied: money(left),
        in_books: rows.some((r) => inBooks.has(r.id)),
        date: event.paid_on,
        source: sourceOf(event.method),
        reference: event.bank_reference ?? "",
        amount: money(event.amount_paise),
        applied_to: numbers || "Not applied",
        is_applied: event.applied_paise > 0,
        status_label: label,
        status_tone: tone,
        ...action,
        allocations: rows.map(allocation),
      },
    });
  }

  for (const p of payments) {
    if (p.money_event_id) continue;
    const status = paymentStatus(p.invoice_amount_paise, balanceOf(p.invoice_id), tdsRate);
    cards.push({
      date: p.paid_on,
      created: p.created_at,
      item: {
        payment_id: p.id,
        event_id: null,
        unapplied: "0.00",
        in_books: false,
        date: p.paid_on,
        source: sourceOf(p.method),
        reference: p.reference ?? "",
        amount: money(p.amount_paise),
        applied_to: p.invoice_number,
        is_applied: true,
        status_label: status.label,
        status_tone: status.tone,
        // A payment from the books is changed in the books; here it can only be looked at.
        action_kind: "view_split",
        action_label: "View split",
        allocations: [allocation(p)],
      },
    });
  }

  cards.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      b.created.localeCompare(a.created) ||
      a.item.payment_id.localeCompare(b.item.payment_id),
  );

  const since = addDays(today, -90);
  const received =
    payments
      .filter((p) => !p.money_event_id && p.paid_on >= since)
      .reduce((sum, p) => sum + p.amount_paise, 0) +
    events
      .filter((e) => e.status !== "dismissed" && e.paid_on >= since)
      .reduce((sum, e) => sum + e.amount_paise, 0);
  const unapplied = events
    .filter((e) => e.status !== "dismissed")
    .reduce((sum, e) => sum + (e.amount_paise - e.applied_paise), 0);

  return {
    stats: { received_90d: money(received), unapplied_total: money(unapplied) },
    items: cards.map((c) => c.item),
  };
}
