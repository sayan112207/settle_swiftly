/**
 * Payer grade rules (PRD 06 §5). Pure, so the screens, the API, the monthly
 * job and the tests all reach the same answer.
 */

export const GRADES = ["A", "B", "C", "D"] as const;
export type Grade = (typeof GRADES)[number];
export type GradeOrNew = Grade | "New";
export type Tone = "Gentle" | "Standard" | "Firm";

export type GradeEffect = {
  tone: Tone;
  /** Multiplies the chase priority score. */
  priority: number;
};

export type GradeSettings = {
  /** Upper bound of each band in weighted days late. Above `C` is D. */
  max_days: { A: number; B: number; C: number };
  effects: Record<Grade, GradeEffect>;
  /** Whether grades change reminder tone and chase ranking, or are only shown. */
  apply_effects: boolean;
  min_invoices: number;
  lookback_months: number;
};

export const DEFAULT_SETTINGS: GradeSettings = {
  max_days: { A: 10, B: 30, C: 60 },
  effects: {
    A: { tone: "Gentle", priority: 0.9 },
    B: { tone: "Standard", priority: 1 },
    C: { tone: "Firm", priority: 1.15 },
    D: { tone: "Firm", priority: 1.25 },
  },
  apply_effects: false,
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

const TONES: readonly Tone[] = ["Gentle", "Standard", "Firm"];

/** The worse of two letters. `New` isn't a rank, so the first argument wins over it. */
export function worse(now: GradeOrNew, other: GradeOrNew): GradeOrNew {
  if (now === "New" || other === "New") return now;
  return GRADES.indexOf(now) >= GRADES.indexOf(other) ? now : other;
}

/** A month's recorded result: what was in force, and what the figures said. */
export type Snapshot = { grade: GradeOrNew; calculated: GradeOrNew };

/**
 * The grade the monthly run puts in force. Getting worse is immediate; getting
 * better needs two runs in a row that both say so.
 */
export function monthlyGrade(calculated: GradeOrNew, last: Snapshot | null): GradeOrNew {
  if (!last || calculated === "New" || last.grade === "New") return calculated;
  if (worse(calculated, last.grade) === calculated) return calculated;
  const lastWasBetter =
    last.calculated !== "New" &&
    last.calculated !== last.grade &&
    worse(last.grade, last.calculated) === last.grade;
  return lastWasBetter ? worse(calculated, last.calculated) : last.grade;
}

/**
 * A default cadence step's tone for a graded client. A Firm grade firms up
 * everything from the due date on; a Gentle one softens each step by one. It
 * never drops below the tone already sent on this invoice.
 */
export function toneForGrade(
  stepTone: Tone,
  gradeTone: Tone,
  beforeDue: boolean,
  lastSent: Tone | null,
): Tone {
  let tone = stepTone;
  if (gradeTone === "Firm" && !beforeDue) tone = "Firm";
  if (gradeTone === "Gentle") tone = TONES[Math.max(0, TONES.indexOf(stepTone) - 1)]!;
  return lastSent && TONES.indexOf(lastSent) > TONES.indexOf(tone) ? lastSent : tone;
}

/** What one invoice contributes to its client's grade. */
export type GradeInvoice = {
  status: "open" | "partially_paid" | "paid" | "written_off";
  amount: number;
  due_date: string;
  updated_on: string;
  disputed: boolean;
  last_promise_broken_at: string | null;
  payments: readonly { amount: number; paid_on: string }[];
};

/** Days since the epoch, so two ISO dates can be subtracted. */
const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
/** The ISO date `months` before `iso`. */
const monthsBefore = (iso: string, months: number) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString().slice(0, 10);
};

/** Days a written-off invoice counts as. */
const WRITTEN_OFF_DAYS = 180;

/** Turns one client's invoices into the figures `gradeFor` reads. */
export function gradeInputs(
  invoices: readonly GradeInvoice[],
  today: string,
  lookbackMonths: number,
): GradeInputs {
  const since = monthsBefore(today, lookbackMonths);
  const promisesSince = monthsBefore(today, 6);
  let weighted = 0;
  let amount = 0;
  let paid = 0;
  let oldest = 0;
  let broken = 0;
  for (const invoice of invoices) {
    if (invoice.disputed) continue;
    if (invoice.last_promise_broken_at && invoice.last_promise_broken_at >= promisesSince) {
      broken += 1;
    }
    let days: number | null = null;
    if (invoice.status === "written_off") {
      if (invoice.updated_on >= since) days = WRITTEN_OFF_DAYS;
    } else {
      const received = invoice.payments.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
      if (invoice.status === "paid" || received >= Math.round(invoice.amount * 100)) {
        // Imported history without a settlement date can't be measured.
        const settled = invoice.payments
          .map((p) => p.paid_on)
          .sort()
          .at(-1);
        if (settled && settled >= since) {
          days = Math.max(0, dayNumber(settled) - dayNumber(invoice.due_date));
        }
      } else {
        oldest = Math.max(oldest, dayNumber(today) - dayNumber(invoice.due_date));
      }
    }
    if (days === null) continue;
    weighted += days * invoice.amount;
    amount += invoice.amount;
    paid += 1;
  }
  return {
    weighted_days_late: amount > 0 ? Math.round(weighted / amount) : 0,
    paid_invoices: paid,
    oldest_open_overdue_days: oldest,
    broken_promises: broken,
  };
}
