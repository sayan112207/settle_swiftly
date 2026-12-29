import { GradeBadge } from "@/components/app/grades/GradeBadge";
import { formatINR } from "@/lib/format";
import type { GradeOrNew } from "@/lib/payer-grades/rules";

export type GradeFilter = GradeOrNew | "dropped" | null;

export type GradeTotal = { grade: GradeOrNew; count: number; outstanding: number };

const BAR: Record<GradeOrNew, string> = {
  A: "bg-accent",
  B: "bg-fg-muted",
  C: "bg-warn",
  D: "bg-danger",
  New: "bg-alt",
};

/**
 * One control for both the summary and the filter: where the money sits by
 * grade, and a click narrows the table to it.
 */
export function GradeStrip({
  totals,
  dropped,
  selected,
  onSelect,
}: {
  totals: GradeTotal[];
  dropped: number;
  selected: GradeFilter;
  onSelect: (next: GradeFilter) => void;
}) {
  const all = totals.reduce((sum, t) => sum + t.outstanding, 0);
  return (
    <section aria-label="Outstanding by payer grade" className="space-y-2">
      <div className="overflow-hidden rounded-card border border-hairline bg-card">
        <div className="flex h-1.5 gap-px" aria-hidden="true">
          {totals.map((t) =>
            t.outstanding > 0 ? (
              <span
                key={t.grade}
                className={BAR[t.grade]}
                style={{ flexGrow: t.outstanding / all }}
              />
            ) : null,
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5">
          {totals.map((t) => {
            const on = selected === t.grade;
            return (
              <button
                key={t.grade}
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(on ? null : t.grade)}
                className={`flex items-center gap-3 px-4 py-3 text-left transition-colors ${on ? "bg-accent-tint" : "hover:bg-hovered"}`}
              >
                <GradeBadge grade={t.grade} />
                <span>
                  <span className="tnum block text-body font-bold text-fg">
                    {formatINR(t.outstanding.toFixed(2))}
                  </span>
                  <span className="block text-prose text-fg-muted">
                    {t.count} {t.count === 1 ? "client" : "clients"}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-prose text-fg-muted">
        {dropped > 0 ? (
          <button
            type="button"
            aria-pressed={selected === "dropped"}
            onClick={() => onSelect(selected === "dropped" ? null : "dropped")}
            className={`rounded-pill border px-3 py-1 font-semibold ${selected === "dropped" ? "border-danger bg-danger-tint text-danger" : "border-stroke bg-card text-danger hover:bg-hovered"}`}
          >
            ↓ {dropped} dropped this month
          </button>
        ) : null}
        {selected ? (
          <button
            type="button"
            className="font-semibold text-accent"
            onClick={() => onSelect(null)}
          >
            Show all
          </button>
        ) : null}
        <span>Grades are internal. Clients never see them.</span>
      </div>
    </section>
  );
}
