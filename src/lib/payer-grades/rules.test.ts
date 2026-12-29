import { describe, expect, test } from "bun:test";

import {
  DEFAULT_SETTINGS as s,
  gradeFor,
  gradeInputs,
  monthlyGrade,
  settingsProblem,
  toneForGrade,
  type GradeInvoice,
  type GradeInputs,
} from "@/lib/payer-grades/rules";

const grade = (over: Partial<GradeInputs>) =>
  gradeFor(
    {
      weighted_days_late: 0,
      paid_invoices: 9,
      oldest_open_overdue_days: 0,
      broken_promises: 0,
      ...over,
    },
    s,
  ).grade;

describe("gradeFor", () => {
  test("bands include their upper bound", () => {
    expect([10, 11, 30, 31, 60, 61].map((d) => grade({ weighted_days_late: d }))).toEqual([
      "A",
      "B",
      "B",
      "C",
      "C",
      "D",
    ]);
  });

  test("the PRD's Meridian example is a B", () => {
    const days = [0, 41, 32, 0, 41, 35, 47, 34, 31];
    const average = Math.round(days.reduce((sum, d) => sum + d, 0) / days.length);
    expect(average).toBe(29);
    expect(grade({ weighted_days_late: average, broken_promises: 1 })).toBe("B");
  });

  test("two broken promises drop one grade", () => {
    expect(grade({ weighted_days_late: 29, broken_promises: 2 })).toBe("C");
  });

  test("an old open invoice caps the grade, even for a new client", () => {
    expect(grade({ oldest_open_overdue_days: 61 })).toBe("C");
    expect(grade({ oldest_open_overdue_days: 91, paid_invoices: 0 })).toBe("D");
    expect(grade({ paid_invoices: 2 })).toBe("New");
  });

  test("bands must rise", () => {
    expect(settingsProblem({ ...s, max_days: { A: 30, B: 30, C: 60 } })).toBe(
      "Each band must end later than the one before it.",
    );
    expect(settingsProblem(s)).toBe(null);
  });
});

const invoice = (over: Partial<GradeInvoice>): GradeInvoice => ({
  status: "paid",
  amount: 100,
  due_date: "2026-10-01",
  updated_on: "2026-10-01",
  disputed: false,
  last_promise_broken_at: null,
  payments: [{ amount: 100, paid_on: "2026-10-11" }],
  ...over,
});

describe("gradeInputs", () => {
  const read = (rows: GradeInvoice[]) => gradeInputs(rows, "2026-12-30", 12);

  test("weights days late by amount and floors early payment at zero", () => {
    const early = invoice({ amount: 300, payments: [{ amount: 300, paid_on: "2026-09-20" }] });
    expect(read([invoice({}), early]).weighted_days_late).toBe(3);
  });

  test("skips disputed, undated and old invoices", () => {
    const rows = [
      invoice({ disputed: true }),
      invoice({ payments: [] }),
      invoice({ payments: [{ amount: 100, paid_on: "2025-11-01" }] }),
    ];
    expect(read(rows).paid_invoices).toBe(0);
  });

  test("counts written-off as 180 days and finds the oldest open one", () => {
    const rows = [
      invoice({ status: "written_off", payments: [] }),
      invoice({ status: "partially_paid", payments: [{ amount: 50, paid_on: "2026-10-05" }] }),
    ];
    expect(read(rows).weighted_days_late).toBe(180);
    expect(read(rows).oldest_open_overdue_days).toBe(90);
  });
});

describe("monthlyGrade", () => {
  test("worse is immediate, better takes two runs", () => {
    expect(monthlyGrade("D", { grade: "B", calculated: "B" })).toBe("D");
    expect(monthlyGrade("B", { grade: "C", calculated: "C" })).toBe("C");
    expect(monthlyGrade("B", { grade: "C", calculated: "B" })).toBe("B");
    expect(monthlyGrade("A", { grade: "C", calculated: "B" })).toBe("B");
    expect(monthlyGrade("A", null)).toBe("A");
  });
});

describe("toneForGrade", () => {
  test("shifts the default tone but never below what was sent", () => {
    expect(toneForGrade("Standard", "Firm", false, null)).toBe("Firm");
    expect(toneForGrade("Gentle", "Firm", true, null)).toBe("Gentle");
    expect(toneForGrade("Firm", "Gentle", false, null)).toBe("Standard");
    expect(toneForGrade("Firm", "Gentle", false, "Firm")).toBe("Firm");
    expect(toneForGrade("Standard", "Standard", false, null)).toBe("Standard");
  });
});
