import { describe, expect, test } from "bun:test";

import {
  addDays,
  annualisedCost,
  creditSplit,
  DEFAULT_POLICY,
  discountAmount,
  ineligibleReason,
  offerState,
  payByDate,
  type EligibilityInput,
  type OfferTerms,
} from "@/lib/early-discount/rules";

// The PRD's worked example: INV-1061, ₹64,000, issued 20 December 2026.
const offer: OfferTerms = {
  amount: 1280,
  ends_on: "2026-12-30",
  pay_by: "2026-12-31",
  status: "open",
  withdrawn_on: null,
  closed_reason: null,
};
const paid = (amount: number, paid_on: string) => [{ amount, paid_on }];

describe("figures", () => {
  test("matches the worked example", () => {
    expect(discountAmount(64000, 2)).toBe(1280);
    expect(creditSplit(1280, "gst", 18)).toEqual({ value: 1084.75, gst: 195.25, total: 1280 });
    expect(creditSplit(1280, "commercial", 18)).toEqual({ value: 1280, gst: 0, total: 1280 });
    expect(addDays("2026-12-20", 10)).toBe("2026-12-30");
    expect(annualisedCost(2, 20).toFixed(1)).toBe("37.2");
  });

  test("grace skips Sundays and the second and fourth Saturday", () => {
    expect(payByDate("2026-12-30", 1)).toBe("2026-12-31");
    // Fri 8 Jan 2027: the 9th is a second Saturday, the 10th a Sunday.
    expect(payByDate("2027-01-08", 1)).toBe("2027-01-11");
    expect(payByDate("2027-01-08", 0)).toBe("2027-01-08");
  });
});

describe("offerState", () => {
  test("moves from open to ending, grace and lapsed", () => {
    expect(offerState(offer, 64000, [], "2026-12-25")).toBe("open");
    expect(offerState(offer, 64000, [], "2026-12-29")).toBe("ending");
    expect(offerState(offer, 64000, [], "2026-12-31")).toBe("grace");
    expect(offerState(offer, 64000, [], "2027-01-01")).toBe("lapsed");
  });

  test("a payment in time is claimed; on 4 January it is late", () => {
    expect(offerState(offer, 64000, paid(62720, "2026-12-30"), "2027-01-04")).toBe("claimed");
    expect(offerState(offer, 64000, paid(62720, "2027-01-04"), "2027-01-04")).toBe("late");
    const lapsed: OfferTerms = { ...offer, status: "lapsed" };
    expect(offerState(lapsed, 64000, paid(62720, "2027-01-04"), "2027-01-05")).toBe("late");
    const refused: OfferTerms = { ...lapsed, closed_reason: "refused" };
    expect(offerState(refused, 64000, paid(62720, "2026-12-30"), "2027-01-05")).toBe("lapsed");
  });

  test("a part payment or a full one earns nothing", () => {
    expect(offerState(offer, 64000, paid(30000, "2026-12-25"), "2026-12-25")).toBe("open");
    expect(offerState(offer, 64000, paid(64000, "2026-12-25"), "2026-12-25")).toBe("lapsed");
  });

  test("withdrawing keeps money already sent in time", () => {
    const gone: OfferTerms = { ...offer, status: "withdrawn", withdrawn_on: "2026-12-27" };
    expect(offerState(gone, 64000, paid(62720, "2026-12-26"), "2026-12-28")).toBe("claimed");
    expect(offerState(gone, 64000, paid(62720, "2026-12-28"), "2026-12-28")).toBe("withdrawn");
  });
});

describe("ineligibleReason", () => {
  const invoice: EligibilityInput = {
    amount: 64000,
    issue_date: "2026-12-20",
    status: "open",
    paid: 0,
    disputed: false,
    grade: "B",
    oldest_overdue_days: 0,
  };
  const why = (over: Partial<EligibilityInput>, today = "2026-12-25") =>
    ineligibleReason({ ...invoice, ...over }, DEFAULT_POLICY, today);

  test("passes an eligible invoice", () => {
    expect(why({})).toBeNull();
  });

  test("refuses each way of not qualifying", () => {
    expect(typeof why({ paid: 1 })).toBe("string");
    expect(typeof why({ disputed: true })).toBe("string");
    expect(typeof why({ amount: 24999 })).toBe("string");
    expect(typeof why({ grade: "C" })).toBe("string");
    expect(typeof why({ grade: "New" })).toBe("string");
    expect(typeof why({ oldest_overdue_days: 31 })).toBe("string");
    expect(typeof why({}, "2026-12-31")).toBe("string");
  });
});
