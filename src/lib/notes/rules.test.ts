import { describe, expect, test } from "bun:test";

import { gstDeadline, ledger, noteTotals } from "./rules";

const line = (value: number, rate = 18) => ({ description: "x", value, rate });

describe("note totals", () => {
  test("splits GST within a state and charges IGST across states", () => {
    expect(noteTotals([line(20000)], "intra")).toEqual({
      taxable: 20000,
      cgst: 1800,
      sgst: 1800,
      igst: 0,
      total: 23600,
    });
    expect(noteTotals([line(10000)], "inter").igst).toBe(1800);
    expect(noteTotals([line(500, 0)], "intra").total).toBe(500);
  });
});

describe("GST window", () => {
  test("ends 30 November after the financial year of the invoice", () => {
    expect(gstDeadline("2026-10-18")).toBe("2027-11-30");
    expect(gstDeadline("2027-03-31")).toBe("2027-11-30");
    expect(gstDeadline("2027-04-01")).toBe("2028-11-30");
  });
});

describe("ledger", () => {
  test("shows PRD 10's balance after a debit note, a credit note and a payment", () => {
    const rows = ledger(
      { number: "INV-1042", amount: 460000, issue_date: "2026-10-18", due_date: "2026-11-17" },
      [
        { kind: "credit", number: "CN-0007", note_date: "2026-12-22", reason: "", total: 23600 },
        { kind: "debit", number: "DN-0003", note_date: "2026-12-20", reason: "", total: 11800 },
      ],
      [{ amount: 200000, paid_on: "2026-12-24", reference: null }],
    );
    expect(rows.map((r) => r.open)).toEqual([460000, 471800, 448200, 248200]);
  });
});
