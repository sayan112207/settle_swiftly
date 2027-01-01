import { describe, expect, test } from "bun:test";

import {
  ACCOUNT_IDS,
  getMockAccountInvoices,
  getMockAccountPayments,
  mockAddAccountPayment,
  mockApplyAccountPayment,
  mockDismissAccountPayment,
  mockReverseAccountPayment,
  resetAccountsMocks,
} from "@/lib/services/accounts.mocks";

const sharma = ACCOUNT_IDS.sharma;

function openInvoice(number: string) {
  const invoice = getMockAccountInvoices(sharma)
    ?.groups.flatMap((g) => g.invoices)
    .find((i) => i.number === number);
  if (!invoice) throw new Error(`no ${number}`);
  return invoice;
}

const card = (eventId: string) =>
  getMockAccountPayments(sharma)?.items.find((p) => p.event_id === eventId);

describe("mock account payments", () => {
  test("add, split with TDS, allocate the rest, reverse", () => {
    resetAccountsMocks();
    const id = mockAddAccountPayment(sharma, {
      amount_paise: 10000000,
      received_on: "2026-12-20",
      utr: "UTR-1",
    });
    expect(card(id)).toMatchObject({ unapplied: "100000.00", action_kind: "allocate" });

    const a = openInvoice("INV-2288"); // ₹72,000 owed
    const b = openInvoice("INV-2240"); // ₹54,000 owed
    mockApplyAccountPayment(sharma, id, [
      { invoice_id: a.invoice_id, amount_paise: 6480000, tds_paise: 720000 },
      { invoice_id: b.invoice_id, amount_paise: 2000000, tds_paise: 0 },
    ]);
    expect(card(id)).toMatchObject({
      unapplied: "15200.00",
      is_applied: true,
      action_label: "Allocate the rest",
      applied_to: "INV-2288, INV-2240",
    });
    // Cash + TDS comes off what is owed.
    expect(openInvoice("INV-2288").amount_outstanding).toBe("0.00");
    expect(openInvoice("INV-2240").amount_outstanding).toBe("34000.00");

    mockApplyAccountPayment(sharma, id, [
      { invoice_id: b.invoice_id, amount_paise: 1520000, tds_paise: 0 },
    ]);
    expect(card(id)).toMatchObject({ unapplied: "0.00", action_kind: "view_split" });

    mockReverseAccountPayment(sharma, id);
    expect(card(id)).toMatchObject({ unapplied: "100000.00", allocations: [] });
    expect(openInvoice("INV-2288").amount_outstanding).toBe("72000.00");
    expect(openInvoice("INV-2240").amount_outstanding).toBe("54000.00");
  });

  test("refuses more than was received or more than is owed", () => {
    resetAccountsMocks();
    const id = mockAddAccountPayment(sharma, {
      amount_paise: 100000,
      received_on: "2026-12-20",
      utr: "",
    });
    const a = openInvoice("INV-2288");
    expect(() =>
      mockApplyAccountPayment(sharma, id, [
        { invoice_id: a.invoice_id, amount_paise: 100001, tds_paise: 0 },
      ]),
    ).toThrow("more than was received");
    const small = mockAddAccountPayment(sharma, {
      amount_paise: 99999999,
      received_on: "2026-12-20",
      utr: "",
    });
    expect(() =>
      mockApplyAccountPayment(sharma, small, [
        { invoice_id: a.invoice_id, amount_paise: 7200000, tds_paise: 1 },
      ]),
    ).toThrow("more than what is owed");
  });

  test("dismiss removes the card and its unapplied credit", () => {
    resetAccountsMocks();
    const before = getMockAccountPayments(sharma)?.stats.unapplied_total;
    const id = mockAddAccountPayment(sharma, {
      amount_paise: 50000,
      received_on: "2026-12-20",
      utr: "",
    });
    mockDismissAccountPayment(sharma, id);
    expect(card(id) === undefined).toBe(true);
    expect(getMockAccountPayments(sharma)?.stats.unapplied_total).toBe(before);
  });
});
