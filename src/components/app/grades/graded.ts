import { gradeFor, GRADES, type GradeOrNew, type GradeSettings } from "@/lib/payer-grades/rules";
import type { AccountGrade } from "@/lib/services/payer-grades";

/** The letter in force: an unexpired override, else the calculated one. */
export function graded(account: AccountGrade, settings: GradeSettings) {
  const calculated = gradeFor(account, settings);
  const today = new Date().toISOString().slice(0, 10);
  const override = account.override && account.override.until >= today ? account.override : null;
  const grade: GradeOrNew = override?.grade ?? calculated.grade;
  const previous = account.previous_grade;
  const moved =
    previous && grade !== "New" && previous !== grade
      ? GRADES.indexOf(grade) > GRADES.indexOf(previous)
        ? ("down" as const)
        : ("up" as const)
      : null;
  return { grade, calculated, override, moved, previous };
}
