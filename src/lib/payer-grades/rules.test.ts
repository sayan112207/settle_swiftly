import { describe, expect, test } from "bun:test";

import {
  DEFAULT_SETTINGS as s,
  gradeFor,
  settingsProblem,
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
