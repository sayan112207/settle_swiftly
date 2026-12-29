import { gradeFor, GRADES, worse, type GradeOrNew } from "@/lib/payer-grades/rules";
import type { AccountGrade, PayerGrades } from "@/lib/services/payer-grades";

/** The letter in force: a live override, else the figures held to the monthly run. */
export function graded(account: AccountGrade, data: Pick<PayerGrades, "settings" | "today">) {
  const calculated = gradeFor(account, data.settings);
  const override =
    account.override && account.override.until >= data.today ? account.override : null;
  const held = account.held_grade ? worse(calculated.grade, account.held_grade) : calculated.grade;
  const grade: GradeOrNew = override?.grade ?? held;
  const why = override
    ? `Set by hand: ${override.reason}`
    : held === calculated.grade
      ? calculated.why
      : `Figures now say ${calculated.grade}. It moves up after two better monthly checks.`;
  const previous = account.previous_grade;
  const moved =
    previous && previous !== "New" && grade !== "New" && previous !== grade
      ? GRADES.indexOf(grade) > GRADES.indexOf(previous)
        ? ("down" as const)
        : ("up" as const)
      : null;
  return { grade, calculated, override, why, moved, previous };
}
