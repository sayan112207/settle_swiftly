import type { GradeOrNew } from "@/lib/payer-grades/rules";

const CLASSES: Record<GradeOrNew, string> = {
  A: "bg-accent-tint text-accent",
  B: "bg-alt text-fg",
  C: "bg-warn-tint text-warn",
  D: "bg-danger-tint text-danger",
  New: "border border-stroke bg-card text-fg-muted",
};

const SIZES = {
  sm: "h-6 min-w-6 px-1.5 text-pill",
  lg: "h-16 min-w-16 px-3 text-metric",
};

/** The letter. Colour never carries it alone: the text is the grade. */
export function GradeBadge({ grade, size = "sm" }: { grade: GradeOrNew; size?: "sm" | "lg" }) {
  // Plain string, not cn(): tailwind-merge drops a size class beside a colour class.
  return (
    <span
      aria-label={grade === "New" ? "Not graded yet" : `Grade ${grade}`}
      className={`inline-flex shrink-0 items-center justify-center rounded-lg font-bold ${SIZES[size]} ${CLASSES[grade]}`}
    >
      {grade}
    </span>
  );
}
