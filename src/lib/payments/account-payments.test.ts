import { describe, expect, test } from "bun:test";

import { buildAccountPaymentItems, type EventInput, type PaymentInput } from "./account-payments";

const TODAY = "2026-12-31" as const;

const payment = (over: Partial<PaymentInput>): PaymentInput => ({
  id: "p1",
  invoice_id: "i1",
  invoice_number: "INV-1",
  invoice_amount_paise: 6600000,
  amount_paise: 0,
  tds_paise: 0,
  paid_on: "2026-12-20",
  method: null,
  reference: null,
  created_at: "2026-12-20T10:00:00Z",
  money_event_id: null,
  ...over,
});

const event = (over: Partial<EventInput>): EventInput => ({
  id: "e1",
  amount_paise: 10000000,
  applied_paise: 0,
  paid_on: "2026-12-20",
  method: "Added by hand",
  bank_reference: "UTR-1",
  status: "needs_review",
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});

const build = (payments: PaymentInput[], events: EventInput[], inBooks = new Set<string>()) =>
  buildAccountPaymentItems({ payments, events, inBooks, tdsRate: 10, today: TODAY });

describe("account payments tab", () => {
  test("money received here and not allocated asks to be allocated", () => {
    const { items, stats } = build([], [event({})]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      payment_id: "e1",
      event_id: "e1",
      amount: "100000.00",
      unapplied: "100000.00",
      is_applied: false,
      action_kind: "allocate",
      action_label: "Allocate",
      status_label: "Not applied yet",
      status_tone: "danger",
      applied_to: "Not applied",
      source: "Manual",
      allocations: [],
    });
    expect(stats).toEqual({ received_90d: "100000.00", unapplied_total: "100000.00" });
  });

  test("a split across invoices is one card, with cash and TDS per invoice", () => {
    const rows = [
      payment({ id: "p1", amount_paise: 5940000, tds_paise: 660000, money_event_id: "e1" }),
      payment({
        id: "p2",
        invoice_id: "i2",
        invoice_number: "INV-2",
        invoice_amount_paise: 5000000,
        amount_paise: 3000000,
        money_event_id: "e1",
      }),
    ];
    const { items, stats } = build(rows, [event({ applied_paise: 8940000 })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      unapplied: "10600.00",
      is_applied: true,
      action_kind: "allocate",
      action_label: "Allocate the rest",
      status_label: "₹10,600.00 not applied yet",
      status_tone: "warn",
      applied_to: "INV-1, INV-2",
    });
    expect(items[0]?.allocations).toEqual([
      { invoice_id: "i1", invoice_number: "INV-1", amount: "59400.00", tds: "6600.00" },
      { invoice_id: "i2", invoice_number: "INV-2", amount: "30000.00", tds: "0.00" },
    ]);
    // Cash received counts once, from the event, not again from its payment rows.
    expect(stats).toEqual({ received_90d: "100000.00", unapplied_total: "10600.00" });
  });

  test("a fully allocated payment shows what is still due on its invoices", () => {
    const part = build(
      [payment({ amount_paise: 3000000, money_event_id: "e1" })],
      [event({ amount_paise: 3000000, applied_paise: 3000000, status: "applied" })],
    ).items[0];
    expect(part).toMatchObject({
      action_kind: "view_split",
      status_label: "Part payment · ₹36,000.00 still due",
      status_tone: "warn",
    });

    const settled = build(
      [payment({ amount_paise: 5940000, tds_paise: 660000, money_event_id: "e1" })],
      [event({ amount_paise: 5940000, applied_paise: 5940000, status: "applied" })],
    ).items[0];
    expect(settled).toMatchObject({ status_label: "Settled in full", status_tone: "muted" });
  });

  test("in the books only when one of its own rows is", () => {
    const rows = [payment({ id: "p9", amount_paise: 100, money_event_id: "e1" })];
    const events = [event({ amount_paise: 100, applied_paise: 100, status: "applied" })];
    expect(build(rows, events).items[0]?.in_books).toBe(false);
    expect(build(rows, events, new Set(["p9"])).items[0]?.in_books).toBe(true);
  });

  test("kept on account still counts as unapplied credit and can be allocated", () => {
    const { items, stats } = build([], [event({ status: "on_account" })]);
    expect(items[0]).toMatchObject({ status_label: "Kept on account", action_kind: "allocate" });
    expect(stats.unapplied_total).toBe("100000.00");
  });

  test("dismissed money is left out entirely", () => {
    expect(build([], [event({ status: "dismissed" })])).toEqual({
      stats: { received_90d: "0.00", unapplied_total: "0.00" },
      items: [],
    });
  });

  test("a payment from the books is read only, one card per invoice", () => {
    const { items } = build(
      [
        payment({ id: "b1", amount_paise: 5940000, method: "Bank alert", reference: "UTR-B" }),
        payment({ id: "b2", amount_paise: 100, paid_on: "2026-06-01" }),
      ],
      [],
    );
    expect(items.map((i) => i.payment_id)).toEqual(["b1", "b2"]);
    expect(items[0]).toMatchObject({
      event_id: null,
      unapplied: "0.00",
      source: "Bank alert",
      action_kind: "view_split",
      // The rest of INV-1 matches 10% TDS, so it reads as a TDS shortfall.
      status_label: "TDS shortfall ₹6,599.00",
    });
  });

  test("newest first, and only the last 90 days count as received", () => {
    const { items, stats } = build(
      [payment({ id: "old", amount_paise: 500, paid_on: "2026-09-01" })],
      [event({ id: "new", amount_paise: 700, paid_on: "2026-12-30" })],
    );
    expect(items.map((i) => i.payment_id)).toEqual(["new", "old"]);
    expect(stats.received_90d).toBe("7.00");
  });
});
