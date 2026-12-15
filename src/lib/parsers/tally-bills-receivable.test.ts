import { describe, expect, test } from "bun:test";

import {
  looksLikeTallyBillsReceivable,
  parseTallyBillsReceivable,
  readTallyAmount,
  readTallyDate,
} from "@/lib/parsers/tally-bills-receivable";

/**
 * Shaped like TallyPrime's Bills Receivable report exported as "ASCII (Comma
 * delimited)": company preamble, title, period, a two-row header, Dr/Cr
 * amounts, `d-Mmm-yy` dates, an On Account line and a total row. Replace with a
 * real export once one is available.
 */
const TALLY_EXPORT = [
  "Meridian Traders Co",
  "12 MG Road, Bengaluru",
  "Bills Receivable",
  "1-Apr-26 to 4-Dec-26",
  "Date,Ref. No.,Party's Name,Pending,Due on,Overdue",
  ",,,Amount,,by Days",
  '3-Sep-26,INV-2088,Patel & Sons,"1,18,000.00 Dr",3-Oct-26,62',
  '28-Sep-26,INV-2117,Northline Creative,"48,000.00 Dr",28-Oct-26,37',
  '1-Oct-26,On Account,Vertex Labs Pvt Ltd,"5,000.00 Cr",,',
  '15-Oct-26,INV-2131,Kaveri & Sons,"2,000.00 Cr",14-Nov-26,20',
  '20-Nov-26,INV-2140,Saraswat Textiles Pvt Ltd,"4,80,000.00 Dr",,',
  ',,Total,"6,39,000.00 Dr",,',
].join("\r\n");

describe("Tally Bills Receivable import", () => {
  test("recognises a Tally export and not a plain invoice CSV", () => {
    expect(looksLikeTallyBillsReceivable(TALLY_EXPORT, ",")).toBe(true);
    expect(
      looksLikeTallyBillsReceivable(
        "Account,Invoice #,Amount,Invoice date,Due date\nAcme,INV-1,500,2026-08-01,2026-08-30",
        ",",
      ),
    ).toBe(false);
  });

  test("reads open bills past the preamble and a two-row header", () => {
    const { rows } = parseTallyBillsReceivable(TALLY_EXPORT, ",");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      account: "Patel & Sons",
      invoice_number: "INV-2088",
      amount: "118000.00",
      issue_date: "2026-09-03",
      due_date: "2026-10-03",
    });
  });

  test("a bill with no due date is due on its bill date", () => {
    const { rows } = parseTallyBillsReceivable(TALLY_EXPORT, ",");
    const saraswat = rows.find((row) => row.invoice_number === "INV-2140");
    expect(saraswat?.due_date).toBe("2026-11-20");
  });

  test("skips On Account amounts, credit balances and the total row, with reasons", () => {
    const { skipped } = parseTallyBillsReceivable(TALLY_EXPORT, ",");
    expect(skipped).toHaveLength(2);
    expect(skipped[0]?.line).toBe(9);
    expect(skipped[1]?.reason.includes("credit balance")).toBe(true);
  });

  test("reads a one-row header pasted from a spreadsheet", () => {
    const { rows } = parseTallyBillsReceivable(
      "Date\tRef. No.\tParty's Name\tPending Amount\tDue on\n01-04-2026\tINV-9\tAcme\t1500\t01-05-2026",
      "\t",
    );
    expect(rows[0]?.amount).toBe("1500");
    expect(rows[0]?.due_date).toBe("2026-05-01");
  });

  test("throws when there is no Tally header", () => {
    expect(() => parseTallyBillsReceivable("a,b\n1,2", ",")).toThrow("Tally");
  });
});

describe("Tally cell readers", () => {
  test("amounts: Dr, Cr, brackets, minus, Indian grouping, blanks", () => {
    expect(readTallyAmount("1,18,000.00 Dr")).toEqual({ amount: "118000.00", credit: false });
    expect(readTallyAmount("5,000.00 Cr")).toEqual({ amount: "5000.00", credit: true });
    expect(readTallyAmount("(2,000.00)")).toEqual({ amount: "2000.00", credit: true });
    expect(readTallyAmount("-750")).toEqual({ amount: "750", credit: true });
    expect(readTallyAmount("-2,000.00 Cr")).toEqual({ amount: "2000.00", credit: true });
    expect(readTallyAmount("")).toBeNull();
    expect(readTallyAmount("0.00 Dr")).toBeNull();
    expect(readTallyAmount("n/a")).toBeNull();
  });

  test("dates: Tally's d-Mmm-yy, long months, numeric day-first, ISO, blanks", () => {
    expect(readTallyDate("3-Sep-26")).toBe("2026-09-03");
    expect(readTallyDate("03-September-2026")).toBe("2026-09-03");
    expect(readTallyDate("3/9/2026")).toBe("2026-09-03");
    expect(readTallyDate("2026-09-03")).toBe("2026-09-03");
    expect(readTallyDate("")).toBe("");
    expect(readTallyDate("by Days")).toBe("");
  });
});
