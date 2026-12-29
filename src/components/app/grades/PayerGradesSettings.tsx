import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { AppSkeleton } from "@/components/app/AppSkeleton";
import { GradeBadge } from "@/components/app/grades/GradeBadge";
import {
  bandLabel,
  DEFAULT_SETTINGS,
  gradeFor,
  GRADES,
  settingsProblem,
  type Grade,
  type GradeEffect,
  type GradeOrNew,
  type GradeSettings,
  type Tone,
} from "@/lib/payer-grades/rules";
import { featureErrorMessage } from "@/lib/services/feature-api";
import {
  getPayerGrades,
  payerGradesKey,
  saveGradeSettings,
  type PayerGrades,
} from "@/lib/services/payer-grades";

const HEAD = "px-4 py-3 text-eyebrow font-semibold tracking-widest text-fg-muted uppercase";

/** Settings → Payer grades. */
export function PayerGradesSettings({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({ queryKey: payerGradesKey, queryFn: getPayerGrades, retry: false });

  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-section font-bold tracking-tight text-fg">Payer grades</h2>
        <p className="mt-1 text-prose text-fg-soft">
          A to D from how each client has paid. Internal only.
        </p>
      </header>
      {query.isPending ? <AppSkeleton className="h-64 w-full" /> : null}
      {query.isError ? (
        <p className="rounded-card border border-hairline bg-card p-10 text-center text-body font-semibold text-fg">
          {featureErrorMessage(query.error, "Couldn't load grade settings.")}
        </p>
      ) : null}
      {query.data ? <Form data={query.data} canEdit={canEdit} /> : null}
    </div>
  );
}

/** How many clients each letter would hold under these settings. */
function counts(data: PayerGrades, settings: GradeSettings) {
  const result: Record<GradeOrNew, number> = { A: 0, B: 0, C: 0, D: 0, New: 0 };
  for (const account of data.accounts) result[gradeFor(account, settings).grade] += 1;
  return result;
}

function Form({ data, canEdit }: { data: PayerGrades; canEdit: boolean }) {
  const [draft, setDraft] = useState<GradeSettings>(data.settings);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => saveGradeSettings(draft),
    onSuccess: () => client.invalidateQueries({ queryKey: payerGradesKey }),
  });
  const problem = settingsProblem(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(data.settings);
  const preview = counts(data, problem ? data.settings : draft);
  const now = counts(data, data.settings);
  const set = <K extends keyof GradeEffect>(grade: Grade, key: K, value: GradeEffect[K]) =>
    setDraft((d) => ({
      ...d,
      effects: { ...d.effects, [grade]: { ...d.effects[grade], [key]: value } },
    }));

  return (
    <fieldset disabled={!canEdit} className="space-y-4">
      <div className="overflow-x-auto rounded-card border border-hairline bg-card">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-hairline">
              <th scope="col" className={HEAD}>
                Grade
              </th>
              <th scope="col" className={HEAD}>
                Days late
              </th>
              <th scope="col" className={HEAD}>
                Tone
              </th>
              <th scope="col" className={HEAD}>
                Priority
              </th>
              <th scope="col" className={HEAD}>
                Credit limit
              </th>
              <th scope="col" className={HEAD}>
                Discount
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                Clients
              </th>
            </tr>
          </thead>
          <tbody>
            {GRADES.map((g) => (
              <tr key={g} className="border-b border-hairline last:border-b-0">
                <td className="px-4 py-3">
                  <GradeBadge grade={g} />
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-body text-fg">
                  {g === "D" ? (
                    bandLabel("D", draft)
                  ) : (
                    <span className="flex items-center gap-2">
                      up to
                      <input
                        type="number"
                        min={0}
                        aria-label={`Grade ${g} ends at, days`}
                        className="field max-w-20"
                        value={draft.max_days[g]}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            max_days: { ...d.max_days, [g]: Number(e.target.value) },
                          }))
                        }
                      />
                    </span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <select
                    aria-label={`Grade ${g} tone`}
                    className="field min-w-32"
                    value={draft.effects[g].tone}
                    onChange={(e) => set(g, "tone", e.target.value as Tone)}
                  >
                    <option>Gentle</option>
                    <option>Standard</option>
                    <option>Firm</option>
                  </select>
                </td>
                <td className="px-4 py-3">
                  <input
                    type="number"
                    step={0.05}
                    min={0.05}
                    aria-label={`Grade ${g} priority multiplier`}
                    className="field max-w-24"
                    value={draft.effects[g].priority}
                    onChange={(e) => set(g, "priority", Number(e.target.value))}
                  />
                </td>
                <td className="px-4 py-3">
                  <select
                    aria-label={`Grade ${g} credit limit`}
                    className="field min-w-32"
                    value={draft.effects[g].limit_months}
                    onChange={(e) => set(g, "limit_months", Number(e.target.value))}
                  >
                    <option value={3}>3 months</option>
                    <option value={2}>2 months</option>
                    <option value={1}>1 month</option>
                    <option value={0}>Advance only</option>
                  </select>
                </td>
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    aria-label={`Offer a discount to grade ${g}`}
                    className="size-4"
                    checked={draft.effects[g].discount}
                    onChange={(e) => set(g, "discount", e.target.checked)}
                  />
                </td>
                <td className="tnum px-4 py-3 text-right text-body font-bold text-fg">
                  {preview[g]}
                  {preview[g] !== now[g] ? (
                    <span className="block text-prose font-normal text-fg-muted">now {now[g]}</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="list-disc space-y-1 pl-5 text-prose text-fg-soft">
        <li>
          Under {draft.min_invoices} paid invoices: New, with standard tone. {preview.New} now.
        </li>
        <li>Counts invoices settled in the last {draft.lookback_months} months.</li>
        <li>Two broken promises in 6 months drop one grade.</li>
        <li>An open invoice over 60 days overdue caps the grade at C, over 90 at D.</li>
      </ul>

      {problem ? (
        <p role="alert" className="text-prose font-semibold text-danger">
          {problem}
        </p>
      ) : null}
      {save.isError ? (
        <p role="alert" className="text-prose text-danger">
          {featureErrorMessage(save.error, "Couldn't save. Please try again.")}
        </p>
      ) : null}
      <div className="flex gap-2">
        <AppButton
          loading={save.isPending}
          disabled={!canEdit || !changed || problem !== null}
          onClick={() => save.mutate()}
        >
          Save changes
        </AppButton>
        <AppButton variant="text" onClick={() => setDraft(structuredClone(DEFAULT_SETTINGS))}>
          Reset to defaults
        </AppButton>
      </div>
    </fieldset>
  );
}
