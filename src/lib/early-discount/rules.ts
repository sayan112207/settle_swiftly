/**
 * Early payment discount rules (PRD 08). Pure: no clock, network or database.
 * Money is worked in paise; dates are `YYYY-MM-DD` strings.
 */

export const OFFER_GRADES = ["A", "B", "C", "D", "New"] as const;
export type OfferGrade = (typeof OFFER_GRADES)[number];
export type NoteType = "gst" | "commercial";

export type DiscountPolicy = {
  enabled: boolean;
  percent: number;
  /** Window length, counted from the invoice date. */
  days: number;
  grades: OfferGrade[];
  /** Smallest invoice total, in rupees. */
  minimum: number;
  /** Working days of bank delay forgiven after the window ends. */
  grace_days: number;
  note_type: NoteType;
  gst_rate: number;
  /** Email the client two days before the offer ends. */
  remind: boolean;
};

export const DEFAULT_POLICY: DiscountPolicy = {
  enabled: false,
  percent: 2,
  days: 10,
  grades: ["A", "B"],
  minimum: 25000,
  grace_days: 1,
  note_type: "gst",
  gst_rate: 18,
  remind: true,
};

/** Overdue older than this on any invoice rules the client out. */
export const MAX_OVERDUE_DAYS = 30;

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** `date` plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  return new Date(at(date) + days * DAY).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((at(to) - at(from)) / DAY);
}

/** Indian banks close on Sundays and on the second and fourth Saturday. */
function isBankDay(date: string): boolean {
  const day = new Date(at(date));
  const weekday = day.getUTCDay();
  if (weekday === 0) return false;
  const week = Math.ceil(day.getUTCDate() / 7);
  return !(weekday === 6 && (week === 2 || week === 4));
}

/** The last value date that still counts. Bank holidays are not known here. */
export function payByDate(endsOn: string, graceDays: number): string {
  let date = endsOn;
  for (let left = graceDays; left > 0;) {
    date = addDays(date, 1);
    if (isBankDay(date)) left -= 1;
  }
  return date;
}

/** The discount in whole rupees, on the invoice total including GST. */
export function discountAmount(total: number, percent: number): number {
  // Basis points and paise, so 2.5% of an odd figure can't drift.
  return Math.round((Math.round(total * 100) * Math.round(percent * 100)) / 1_000_000);
}

/** A GST-inclusive discount split into the note's value and tax. */
export function creditSplit(total: number, noteType: NoteType, gstRate: number) {
  const paise = Math.round(total * 100);
  const value = noteType === "gst" ? Math.round((paise * 100) / (100 + gstRate)) : paise;
  return { value: value / 100, gst: (paise - value) / 100, total: paise / 100 };
}

/** What the discount costs as a yearly rate, in percent. */
export function annualisedCost(percent: number, daysEarly: number): number {
  if (daysEarly <= 0 || percent >= 100) return 0;
  return (percent / (100 - percent)) * (365 / daysEarly) * 100;
}

export type EligibilityInput = {
  amount: number;
  issue_date: string;
  status: string;
  paid: number;
  disputed: boolean;
  grade: OfferGrade;
  /** The client's oldest open overdue invoice. */
  oldest_overdue_days: number;
};

/** Why this invoice can't carry an offer, or null when it can. */
export function ineligibleReason(
  invoice: EligibilityInput,
  policy: DiscountPolicy,
  today: string,
): string | null {
  if (invoice.status !== "open" || invoice.paid > 0) {
    return "Only an unpaid invoice can carry an offer.";
  }
  if (invoice.disputed) return "This invoice is disputed.";
  if (today > addDays(invoice.issue_date, policy.days)) {
    return `The ${policy.days}-day window from the invoice date has passed.`;
  }
  if (invoice.amount < policy.minimum) return "Below the smallest invoice for the offer.";
  if (!policy.grades.includes(invoice.grade)) {
    return invoice.grade === "New"
      ? "This client is too new to have a grade."
      : `Grade ${invoice.grade} clients aren't offered the discount.`;
  }
  if (invoice.oldest_overdue_days > MAX_OVERDUE_DAYS) {
    return `This client has a balance more than ${MAX_OVERDUE_DAYS} days overdue.`;
  }
  return null;
}

export type OfferTerms = {
  amount: number;
  ends_on: string;
  pay_by: string;
  status: "open" | "taken" | "lapsed" | "withdrawn";
  withdrawn_on: string | null;
  closed_reason: string | null;
};

export type PaymentDated = { amount: number; paid_on: string };

export type OfferState =
  | "open"
  | "ending"
  /** Past the end date but inside the bank grace. */
  | "grace"
  /** The discounted total arrived in time; waiting for someone to apply it. */
  | "claimed"
  /** It arrived, but too late. Only an owner can allow it. */
  | "late"
  | "taken"
  | "lapsed"
  | "withdrawn";

/** Where an offer stands today, given what has been paid against its invoice. */
export function offerState(
  offer: OfferTerms,
  invoiceAmount: number,
  payments: readonly PaymentDated[],
  today: string,
): OfferState {
  if (offer.status === "taken") return "taken";
  if (offer.closed_reason === "refused") return "lapsed";
  const sum = (list: readonly PaymentDated[]) =>
    list.reduce((total, p) => total + Math.round(p.amount * 100), 0);
  const full = Math.round(invoiceAmount * 100);
  const needed = full - Math.round(offer.amount * 100);
  const cutoff =
    offer.withdrawn_on && offer.withdrawn_on < offer.pay_by ? offer.withdrawn_on : offer.pay_by;
  const paid = sum(payments);
  // Paid in full: there is nothing left to discount.
  if (paid < full) {
    if (sum(payments.filter((p) => p.paid_on <= cutoff)) >= needed) return "claimed";
    // Still late after the daily job lapses it, so an owner can decide.
    if (offer.status !== "withdrawn" && paid >= needed) return "late";
  }
  if (offer.status === "withdrawn") return "withdrawn";
  if (offer.status === "lapsed" || paid >= full || today > offer.pay_by) return "lapsed";
  if (today > offer.ends_on) return "grace";
  return daysBetween(today, offer.ends_on) <= 2 ? "ending" : "open";
}

/** Whether the client should still be told about the offer. */
export function isQuotable(state: OfferState): boolean {
  return state === "open" || state === "ending";
}

/** The first problem with a policy, or null. */
export function policyProblem(policy: DiscountPolicy): string | null {
  if (!(policy.percent > 0 && policy.percent <= 20)) return "Discount must be between 0 and 20%.";
  if (!Number.isInteger(policy.days) || policy.days < 1 || policy.days > 90) {
    return "The window must be 1 to 90 days.";
  }
  if (policy.grades.length === 0) return "Pick at least one grade.";
  if (!(policy.minimum >= 0)) return "Smallest invoice can't be negative.";
  if (!Number.isInteger(policy.grace_days) || policy.grace_days < 0 || policy.grace_days > 5) {
    return "Grace must be 0 to 5 working days.";
  }
  if (!(policy.gst_rate >= 0 && policy.gst_rate <= 40)) return "GST rate must be 0 to 40%.";
  return null;
}
