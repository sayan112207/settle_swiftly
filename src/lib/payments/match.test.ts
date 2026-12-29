import { describe, expect, test } from "bun:test";

import { matchCredit, type MatchCredit, type MatchInvoice } from "@/lib/payments/match";

const invoice = (number: string, open: number, gross = open): MatchInvoice => ({
  invoice_id: number,
  number,
  due_date: "2026-11-30",
  gross_paise: gross,
  open_paise: open,
});

const credit = (amount_paise: number, extra: Partial<MatchCredit> = {}): MatchCredit => ({
  amount_paise,
  received_on: "2026-12-20",
  reference: "",
  note: "",
  ...extra,
});

const match = (c: MatchCredit, invoices: MatchInvoice[], rate: number | null = null) =>
  matchCredit(c, invoices, rate, []);

describe("matchCredit", () => {
  test("suggests the one invoice with exactly this amount", () => {
    const result = match(credit(5000000), [invoice("INV-1", 5000000), invoice("INV-2", 700)]);
    expect(result.suggested).toEqual([
      { invoice_id: "INV-1", amount_paise: 5000000, tds_paise: 0 },
    ]);
  });

  test("never picks between two invoices of the same amount", () => {
    const result = match(credit(100), [invoice("INV-1", 100), invoice("INV-2", 100)]);
    expect(result.suggested).toEqual([]);
    expect(result.reason).toContain("Choose one");
  });

  test("a named invoice takes a part payment", () => {
    const result = match(credit(40, { note: "part pymt INV-42." }), [invoice("INV-42", 100)]);
    expect(result.suggested[0]?.amount_paise).toBe(40);
  });

  test("does not read INV-42 inside INV-0042 or INV-420", () => {
    for (const note of ["INV-0042", "INV-420"]) {
      expect(match(credit(40, { note }), [invoice("INV-42", 100)]).suggested).toEqual([]);
    }
  });

  test("suggests TDS on the pre-GST base, within one rupee", () => {
    // ₹1,18,000 invoice, 10% TDS on ₹1,00,000.
    const result = match(credit(10800000 + 100), [invoice("INV-1", 11800000)], 10);
    expect(result.suggested).toEqual([
      { invoice_id: "INV-1", amount_paise: 10800100, tds_paise: 999900 },
    ]);
  });

  test("suggests no TDS beyond the tolerance or without a rate", () => {
    expect(match(credit(10800101), [invoice("INV-1", 11800000)], 10).suggested).toEqual([]);
    expect(match(credit(10800000), [invoice("INV-1", 11800000)]).suggested).toEqual([]);
  });

  test("splits a payment of the whole balance", () => {
    const result = match(credit(300), [invoice("INV-1", 100), invoice("INV-2", 200)]);
    expect(result.suggested.map((s) => s.amount_paise)).toEqual([100, 200]);
  });

  test("flags a repeated UTR", () => {
    const seen = [{ invoice_id: null, amount_paise: 1, paid_on: "2026-01-01", reference: "ab1" }];
    const result = matchCredit(credit(100, { reference: "AB1" }), [], null, seen);
    expect(result.duplicate).toBe(true);
  });

  test("flags the same amount on the same invoice within a day, not after", () => {
    const seen = (paid_on: string) => [
      { invoice_id: "INV-1", amount_paise: 100, paid_on, reference: "" },
    ];
    const invoices = [invoice("INV-1", 100)];
    expect(matchCredit(credit(100), invoices, null, seen("2026-12-19")).duplicate).toBe(true);
    expect(matchCredit(credit(100), invoices, null, seen("2026-12-18")).duplicate).toBe(false);
  });
});
