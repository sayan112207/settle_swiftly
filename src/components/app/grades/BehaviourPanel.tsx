import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { GradeBadge } from "@/components/app/grades/GradeBadge";
import { graded } from "@/components/app/grades/graded";
import { OverrideDialog } from "@/components/app/grades/OverrideDialog";
import { formatINR } from "@/lib/format";
import { bandLabel, GRADES, type Grade, type GradeSettings } from "@/lib/payer-grades/rules";
import { payerGradesKey, setGradeOverride, type AccountGrade } from "@/lib/services/payer-grades";

const CARD = "rounded-card border border-hairline bg-card p-5";
const SCALE: Record<Grade, string> = {
  A: "bg-accent",
  B: "bg-fg-muted",
  C: "bg-warn",
  D: "bg-danger",
};

const day = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** Account → Behaviour: the letter, why, what it changes and how it got there. */
export function BehaviourPanel({
  accountName,
  account,
  settings,
  canEdit,
  onShowInvoices,
}: {
  accountName: string;
  account: AccountGrade;
  settings: GradeSettings;
  canEdit: boolean;
  onShowInvoices: () => void;
}) {
  const [overriding, setOverriding] = useState(false);
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () => setGradeOverride(account.account_id, null),
    onSuccess: () => client.invalidateQueries({ queryKey: payerGradesKey }),
  });
  const { grade, calculated, override } = graded(account, settings);
  const effect = grade === "New" ? null : settings.effects[grade];

  return (
    <div className="space-y-4">
      {override ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-warn-edge bg-warn-tint px-4 py-3">
          <p className="text-body font-semibold text-warn">
            Set to {override.grade} by hand until {day(override.until)}: {override.reason}
            <span className="font-normal"> · calculated grade is {calculated.grade}</span>
          </p>
          {canEdit ? (
            <AppButton variant="text" loading={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </AppButton>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={CARD} aria-label="Why this grade">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-4">
              <GradeBadge grade={grade} size="lg" />
              <div>
                <p className="tnum text-section font-bold text-fg">
                  {account.paid_invoices === 0
                    ? "No paid invoices yet"
                    : `Pays ${account.weighted_days_late} days late`}
                </p>
                <p className="text-prose text-fg-soft">{calculated.why}</p>
              </div>
            </div>
            {canEdit ? (
              <AppButton variant="secondary" onClick={() => setOverriding(true)}>
                Override
              </AppButton>
            ) : null}
          </div>
          {account.paid_invoices > 0 ? (
            <BandScale days={account.weighted_days_late} settings={settings} />
          ) : null}
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3">
            <Fact label="Paid invoices counted" value={account.paid_invoices} />
            <Fact label="Broken promises (6 months)" value={account.broken_promises} />
            <Fact label="Oldest open overdue" value={`${account.oldest_open_overdue_days} days`} />
            <Fact label="Simple average" value={`${account.simple_days_late} days`} />
          </dl>
          {account.broken_promises === 1 ? (
            <p className="mt-4 rounded-lg bg-warn-tint px-3 py-2 text-prose text-warn">
              One more broken promise drops them a grade.
            </p>
          ) : null}
        </section>

        <RecentChart account={account} onShowInvoices={onShowInvoices} />
      </div>

      <section className={CARD} aria-label="What the grade changes">
        <h2 className="text-body font-semibold text-fg">
          {effect ? `What ${grade} changes` : "Until there is a grade"}
        </h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-4">
          <Fact label="Reminder tone" value={effect?.tone ?? "Standard"} />
          <Fact label="Priority" value={`×${effect?.priority ?? 1}`} />
          <Fact
            label="Suggested credit limit"
            value={
              !effect
                ? "Set by hand"
                : effect.limit_months === 0
                  ? "Advance only"
                  : formatINR((Number(account.monthly_billing) * effect.limit_months).toFixed(2))
            }
          />
          <Fact
            label="Early payment discount"
            value={effect?.discount ? "Offered" : "Not offered"}
          />
        </dl>
        <p className="mt-4 text-prose text-fg-muted">
          A tone or limit you set on this account always wins.
        </p>
      </section>

      {account.history.length > 0 ? (
        <section className={CARD} aria-label="Grade history">
          <h2 className="text-body font-semibold text-fg">History</h2>
          <ol className="mt-2">
            {account.history.map((h) => (
              <li key={h.date} className="flex items-center gap-4 border-t border-hairline py-3">
                <span className="tnum w-28 shrink-0 text-prose text-fg-muted">{day(h.date)}</span>
                <GradeBadge grade={h.grade} />
                <span className="text-body text-fg">{h.note}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {overriding ? (
        <OverrideDialog
          accountId={account.account_id}
          accountName={accountName}
          current={grade}
          settings={settings}
          onClose={() => setOverriding(false)}
        />
      ) : null}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-prose text-fg-muted">{label}</dt>
      <dd className="tnum mt-0.5 text-body font-bold text-fg">{value}</dd>
    </div>
  );
}

/** The four bands in a row with a marker, so the distance to the next grade is visible. */
function BandScale({ days, settings }: { days: number; settings: GradeSettings }) {
  // Each band gets the same width; the marker sits proportionally inside its own.
  const { A, B, C } = settings.max_days;
  const edges = [0, A, B, C, C * 1.5];
  let band = 0;
  while (band < 3 && days > edges[band + 1]!) band += 1;
  const inside = Math.min(1, (days - edges[band]!) / (edges[band + 1]! - edges[band]!));
  const left = (band + inside) * 25;

  return (
    <div className="mt-5" role="img" aria-label={`${days} days late on the grade scale`}>
      <div className="relative">
        <div className="flex h-2 gap-0.5 overflow-hidden rounded-full">
          {GRADES.map((g) => (
            <span key={g} className={`flex-1 ${SCALE[g]} opacity-35`} />
          ))}
        </div>
        <span
          className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-fg"
          style={{ left: `${left}%` }}
        />
      </div>
      <div className="mt-2 grid grid-cols-4 text-prose text-fg-muted">
        {GRADES.map((g) => (
          <span key={g}>
            <strong className="text-fg">{g}</strong> {bandLabel(g, settings)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Days late per paid invoice; each bar opens the invoices behind it. */
function RecentChart({
  account,
  onShowInvoices,
}: {
  account: AccountGrade;
  onShowInvoices: () => void;
}) {
  const max = Math.max(30, ...account.recent.map((r) => r.days_late));
  return (
    <section className={`${CARD} flex flex-col`} aria-label="Days late on recent invoices">
      <h2 className="text-body font-semibold text-fg">
        Days late, last {account.recent.length} paid
      </h2>
      {account.recent.length === 0 ? (
        <p className="mt-4 text-body text-fg-muted">Nothing paid yet.</p>
      ) : (
        <ul className="mt-4 flex min-h-48 flex-1 items-stretch gap-2">
          {account.recent.map((r) => (
            <li key={r.number} className="flex min-w-0 flex-1 flex-col">
              <button
                type="button"
                onClick={onShowInvoices}
                title={`${r.number}: ${r.days_late} days late`}
                aria-label={`${r.number}: ${r.days_late} days late. Show invoices`}
                className="group flex flex-1 flex-col justify-end"
              >
                <span className="tnum text-prose text-fg-soft">{r.days_late}</span>
                <span
                  className={`mt-1 w-full rounded-t-md group-hover:opacity-80 ${r.days_late === 0 ? "bg-accent" : r.days_late > 30 ? "bg-danger" : "bg-warn"}`}
                  style={{ height: `${Math.max(3, (r.days_late / max) * 80)}%` }}
                />
              </button>
              <span className="mt-1 truncate text-center text-eyebrow text-fg-muted">
                {r.number.replace("INV-", "")}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-prose text-fg-muted">
        Oldest on the left, by invoice number. Green is on time, red is over 30 days.
      </p>
    </section>
  );
}
