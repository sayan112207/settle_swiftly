import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { AppButton } from "@/components/app/AppButton";
import { AppSkeleton } from "@/components/app/AppSkeleton";
import {
  annualisedCost,
  discountAmount,
  OFFER_GRADES,
  policyProblem,
  type DiscountPolicy,
} from "@/lib/early-discount/rules";
import { formatINR } from "@/lib/format";
import { discountsKey, getDiscounts, saveDiscountPolicy } from "@/lib/services/discounts";
import { featureErrorMessage } from "@/lib/services/feature-api";

/** The invoice and terms the cost example is worked on. */
const EXAMPLE_AMOUNT = 64000;
const TERM_DAYS = 30;

/** Settings → Discounts. */
export function DiscountSettings({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({ queryKey: discountsKey, queryFn: getDiscounts, retry: false });
  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-section font-bold tracking-tight text-fg">Early payment discounts</h2>
        <p className="mt-1 text-prose text-fg-soft">
          An offer you set once, shown on the invoice and in reminders sent while it runs.
        </p>
      </header>
      {query.isPending ? <AppSkeleton className="h-64 w-full" /> : null}
      {query.isError ? (
        <p className="rounded-card border border-hairline bg-card p-10 text-center text-body font-semibold text-fg">
          {featureErrorMessage(query.error, "Couldn't load discount settings.")}
        </p>
      ) : null}
      {query.data ? <Form saved={query.data.policy} canEdit={canEdit} /> : null}
    </div>
  );
}

/** A labelled control in the offer grid. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-prose font-semibold text-fg-soft">
      {label}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

/** A ticked row with a line of explanation. */
function Toggle({
  title,
  help,
  checked,
  onChange,
}: {
  title: string;
  help: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3 rounded-card border border-hairline bg-card p-4">
      <input
        type="checkbox"
        className="mt-1 size-4"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="block text-body font-semibold text-fg">{title}</span>
        <span className="block text-prose text-fg-soft">{help}</span>
      </span>
    </label>
  );
}

function Form({ saved, canEdit }: { saved: DiscountPolicy; canEdit: boolean }) {
  const [draft, setDraft] = useState(saved);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => saveDiscountPolicy(draft),
    onSuccess: () => client.invalidateQueries({ queryKey: discountsKey }),
  });
  const problem = policyProblem(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = <K extends keyof DiscountPolicy>(key: K, value: DiscountPolicy[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const number = (key: "percent" | "days" | "minimum" | "grace_days" | "gst_rate", step = 1) => (
    <input
      type="number"
      className="field"
      min={0}
      step={step}
      value={draft[key]}
      onChange={(e) => set(key, Number(e.target.value))}
    />
  );
  const daysEarly = TERM_DAYS - draft.days;

  return (
    <fieldset disabled={!canEdit} className="space-y-4">
      <Toggle
        title="Offer a discount for early payment"
        help="Eligible unpaid invoices get the offer. Off, no new offers are made; open ones stand."
        checked={draft.enabled}
        onChange={(v) => set("enabled", v)}
      />

      <div className="space-y-4 rounded-card border border-hairline bg-card p-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Discount, %">{number("percent", 0.5)}</Field>
          <Field label="If paid within, days">{number("days")}</Field>
          <Field label="Smallest invoice, ₹">{number("minimum", 1000)}</Field>
          <Field label="Bank delay grace, working days">{number("grace_days")}</Field>
          <Field label="Credit note">
            <select
              className="field"
              value={draft.note_type}
              onChange={(e) => set("note_type", e.target.value as DiscountPolicy["note_type"])}
            >
              <option value="gst">GST credit note</option>
              <option value="commercial">Commercial, no GST</option>
            </select>
          </Field>
          {draft.note_type === "gst" ? (
            <Field label="GST rate on the note, %">{number("gst_rate")}</Field>
          ) : null}
        </div>
        <fieldset>
          <legend className="mb-1.5 text-prose font-semibold text-fg-soft">Offer to grades</legend>
          <div className="flex flex-wrap gap-2">
            {OFFER_GRADES.map((g) => {
              const on = draft.grades.includes(g);
              return (
                <label
                  key={g}
                  className={`cursor-pointer rounded-lg border px-4 py-1.5 text-body font-bold ${on ? "border-accent-line bg-accent-tint text-accent" : "border-stroke text-fg hover:bg-hovered"}`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={on}
                    onChange={() =>
                      set(
                        "grades",
                        OFFER_GRADES.filter((x) => (x === g ? !on : draft.grades.includes(x))),
                      )
                    }
                  />
                  {g}
                </label>
              );
            })}
          </div>
        </fieldset>
      </div>

      {!problem && daysEarly > 0 ? (
        <div className="space-y-2 rounded-card border border-hairline bg-card p-4">
          <h3 className="text-body font-bold text-fg">What it costs you</h3>
          <p className="flex justify-between gap-4 text-prose text-fg-soft">
            <span>
              {formatINR(String(EXAMPLE_AMOUNT))} on {TERM_DAYS}-day terms, paid {daysEarly} days
              early
            </span>
            <span className="tnum font-bold text-fg">
              {formatINR(String(discountAmount(EXAMPLE_AMOUNT, draft.percent)))} given up
            </span>
          </p>
          <p className="flex justify-between gap-4 text-prose text-fg-soft">
            <span>The same as borrowing at</span>
            <span className="tnum font-bold text-danger">
              {annualisedCost(draft.percent, daysEarly).toFixed(1)}% a year
            </span>
          </p>
          <p className="rounded-lg bg-warn-tint px-3 py-2 text-prose text-warn">
            Worth it only where getting cash {daysEarly} days sooner is worth more than this.
          </p>
        </div>
      ) : null}

      <Toggle
        title="Remind the client 2 days before the offer ends"
        help="Emails the primary contact the discounted figure, once."
        checked={draft.remind}
        onChange={(v) => set("remind", v)}
      />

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
      <AppButton
        loading={save.isPending}
        disabled={!canEdit || !changed || problem !== null}
        onClick={() => save.mutate()}
      >
        Save offer
      </AppButton>
    </fieldset>
  );
}
