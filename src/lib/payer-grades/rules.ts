/**
 * Payer grade rules (PRD 06 §5). Pure, so the account page, the settings
 * preview and later the server can all reach the same answer. Moving up only
 * after two monthly runs needs history, so it belongs to the server.
 */

export const GRADES = ["A", "B", "C", "D"] as const;
export type Grade = (typeof GRADES)[number];
export type GradeOrNew = Grade | "New";
export type Tone = "Gentle" | "Standard" | "Firm";

export type GradeEffect = {
  tone: Tone;
  priority: number;
  /** Suggested credit limit, in months of billing. 0 means advance only. */
  limit_months: number;
  discount: boolean;
};

export type GradeSettings = {
  /** Upper bound of each band in weighted days late. Above `C` is D. */
  max_days: { A: number; B: number; C: number };
  effects: Record<Grade, GradeEffect>;
  min_invoices: number;
  lookback_months: number;
};

export const DEFAULT_SETTINGS: GradeSettings = {
  max_days: { A: 10, B: 30, C: 60 },
  effects: {
    A: { tone: "Gentle", priority: 0.9, limit_months: 3, discount: true },
    B: { tone: "Standard", priority: 1, limit_months: 2, discount: true },
    C: { tone: "Firm", priority: 1.15, limit_months: 1, discount: false },
    D: { tone: "Firm", priority: 1.25, limit_months: 0, discount: false },
  },
  min_invoices: 3,
  lookback_months: 12,
};

export type GradeInputs = {
  weighted_days_late: number;
  paid_invoices: number;
  oldest_open_overdue_days: number;
  broken_promises: number;
};

export type GradeResult = {
  grade: GradeOrNew;
  /** The one sentence that explains the letter. */
  why: string;
};

const lower = (grade: Grade, steps: number): Grade =>
  GRADES[Math.min(GRADES.indexOf(grade) + steps, GRADES.length - 1)]!;

export function bandFor(days: number, { max_days }: GradeSettings): Grade {
  if (days <= max_days.A) return "A";
  if (days <= max_days.B) return "B";
  if (days <= max_days.C) return "C";
  return "D";
}

/** "0–10", "11–30", "31–60", "over 60". */
export function bandLabel(grade: Grade, { max_days }: GradeSettings): string {
  if (grade === "A") return `0–${max_days.A}`;
  if (grade === "B") return `${max_days.A + 1}–${max_days.B}`;
  if (grade === "C") return `${max_days.B + 1}–${max_days.C}`;
  return `over ${max_days.C}`;
}

export function gradeFor(input: GradeInputs, settings: GradeSettings): GradeResult {
  // A client who has stopped paying can't keep a good grade, however they paid before.
  const stuck = input.oldest_open_overdue_days;
  const cap: Grade | null = stuck > 90 ? "D" : stuck > 60 ? "C" : null;

  if (input.paid_invoices < settings.min_invoices && !cap) {
    return {
      grade: "New",
      why: `${input.paid_invoices} of ${settings.min_invoices} paid invoices needed for a grade.`,
    };
  }

  const band = bandFor(input.weighted_days_late, settings);
  const afterPromises = input.broken_promises >= 2 ? lower(band, 1) : band;
  if (cap && GRADES.indexOf(cap) > GRADES.indexOf(afterPromises)) {
    return { grade: cap, why: `An open invoice is ${stuck} days overdue, so ${cap} at best.` };
  }
  if (afterPromises !== band) {
    return {
      grade: afterPromises,
      why: `Days late puts them in ${band}; broken promises drop it to ${afterPromises}.`,
    };
  }
  return { grade: band, why: `Days late is in the ${band} band, ${bandLabel(band, settings)}.` };
}

/** Why a set of bands can't be saved, or null. */
export function settingsProblem({ max_days, effects }: GradeSettings): string | null {
  const { A, B, C } = max_days;
  if (![A, B, C].every((n) => Number.isInteger(n) && n >= 0)) return "Use whole days.";
  if (!(A < B && B < C)) return "Each band must end later than the one before it.";
  if (GRADES.some((g) => !(effects[g].priority > 0))) return "Priority must be above zero.";
  return null;
}
