import { getMockAccountsList } from "@/lib/services/accounts.mocks";
import type { AccountGrade } from "@/lib/services/payer-grades";

/** Sample grade inputs for the mock accounts, keyed by the order they are listed in. */

const MERIDIAN_DAYS = [0, 41, 32, 0, 41, 35, 47, 34, 31];

export function sampleGrades(): AccountGrade[] {
  return getMockAccountsList("active").items.map((account, index) => {
    const meridian = account.name.startsWith("Meridian");
    // The list's own figure, so the letter never contradicts the column beside it.
    const days = account.avg_days_late ?? 0;
    const paid = index % 9 === 6 ? 1 : meridian ? 9 : 4 + (index % 6);
    const recent = Array.from({ length: Math.min(paid, 9) }, (_, i) => ({
      number: `INV-${1001 + index * 20 + i}`,
      days_late: meridian ? MERIDIAN_DAYS[i]! : Math.max(0, days + (((i * 7 + index) % 5) - 2) * 6),
    }));
    return {
      account_id: account.account_id,
      weighted_days_late: days,
      simple_days_late: meridian ? 29 : days + 2,
      paid_invoices: paid,
      oldest_open_overdue_days: account.oldest_overdue_days ?? 0,
      broken_promises: meridian ? 1 : index === 3 ? 2 : 0,
      previous_grade: index % 5 === 1 ? "B" : index % 7 === 4 ? "C" : null,
      monthly_billing: "350000.00",
      recent,
      history: meridian
        ? [
            {
              date: "2026-12-01",
              grade: "B",
              note: "Average fell to 29 days after 3 faster payments.",
            },
            { date: "2026-09-01", grade: "C", note: "Average 33 days, one broken promise." },
            { date: "2026-06-01", grade: "B", note: "First grade, on 4 paid invoices." },
          ]
        : [],
      override: null,
    };
  });
}
