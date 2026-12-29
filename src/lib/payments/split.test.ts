import { describe, expect, test } from "bun:test";

import { fromPaise, oldestFirst, splitProblem, toPaise } from "./split";

const invoice = (id: string, open: number, due: string) => ({
  invoice_id: id,
  account_id: "a",
  number: id,
  due_date: due,
  open_paise: open,
});
const invoices = [invoice("B", 500, "2026-12-10"), invoice("A", 300, "2026-11-01")];

describe("split", () => {
  test("parses rupees without floating point", () => {
    expect(toPaise("4,52,203.5")).toBe(45220350);
    expect(toPaise("")).toBe(0);
    expect(toPaise("-1")).toBeNull();
    expect(toPaise("1.234")).toBeNull();
    expect(fromPaise(45220305)).toBe("452203.05");
  });

  test("oldest first fills by due date and stops at the money", () => {
    expect(oldestFirst(400, invoices).map((r) => [r.invoice_id, r.amount_paise])).toEqual([
      ["A", 300],
      ["B", 100],
    ]);
  });

  test("refuses over-application and TDS without cash", () => {
    const row = (amount_paise: number, tds_paise = 0) => ({
      invoice_id: "A",
      amount_paise,
      tds_paise,
    });
    expect(splitProblem(1000, [row(300)], invoices)).toBeNull();
    expect(splitProblem(1000, [row(295, 10)], invoices)).toContain("more than what is owed");
    expect(splitProblem(100, [row(300)], invoices)).toContain("more than was received");
    expect(splitProblem(100, [row(0, 10)], invoices)).toContain("TDS needs a payment");
    expect(splitProblem(100, [], invoices)).toContain("at least one");
  });
});
