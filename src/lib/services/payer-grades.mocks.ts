import type { AccountGrade } from "@/lib/schemas/payer-grades";
import { getMockAccountsList } from "@/lib/services/accounts.mocks";

/** Sample grade figures for the mock accounts, keyed by the order they are listed in. */
export function sampleGrades(): AccountGrade[] {
  return getMockAccountsList("active").items.map((account, index) => ({
    account_id: account.account_id,
    // The list's own figure, so the letter never contradicts the column beside it.
    weighted_days_late: account.avg_days_late ?? 0,
    paid_invoices: index % 9 === 6 ? 1 : 4 + (index % 6),
    oldest_open_overdue_days: account.oldest_overdue_days ?? 0,
    broken_promises: index === 3 ? 2 : 0,
    held_grade: null,
    previous_grade: index % 5 === 1 ? "B" : index % 7 === 4 ? "C" : null,
    override: null,
  }));
}
