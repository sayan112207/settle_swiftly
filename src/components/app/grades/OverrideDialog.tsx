import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GRADES, type Grade, type GradeOrNew } from "@/lib/payer-grades/rules";
import { featureErrorMessage } from "@/lib/services/feature-api";
import { payerGradesKey, setGradeOverride, type PayerGrades } from "@/lib/services/payer-grades";

/** Set a grade by hand, with a reason and an end date. */
export function OverrideDialog({
  accountId,
  accountName,
  current,
  data,
  onClose,
}: {
  accountId: string;
  accountName: string;
  current: GradeOrNew;
  data: PayerGrades;
  onClose: () => void;
}) {
  const id = useId();
  const [grade, setGrade] = useState<Grade>(current === "New" ? "B" : current);
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const tomorrow = new Date(Date.parse(`${data.today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const effect = data.settings.effects[grade];
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => setGradeOverride(accountId, { grade, reason: reason.trim(), until }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: payerGradesKey });
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="app-shell app-theme max-w-md bg-card">
        <DialogTitle className="text-section font-bold text-fg">Override grade</DialogTitle>
        <DialogDescription className="text-prose text-fg-soft">
          {accountName}. The calculated grade returns after the end date.
        </DialogDescription>

        <fieldset>
          <legend className="mb-2 text-prose font-semibold text-fg">Treat as</legend>
          <div className="grid grid-cols-4 gap-2">
            {GRADES.map((g) => (
              <label
                key={g}
                className={`cursor-pointer rounded-lg border py-2 text-center text-body font-bold ${g === grade ? "border-accent-line bg-accent-tint text-accent" : "border-stroke text-fg hover:bg-hovered"}`}
              >
                <input
                  type="radio"
                  name={`${id}-grade`}
                  className="sr-only"
                  checked={g === grade}
                  onChange={() => setGrade(g)}
                />
                {g}
              </label>
            ))}
          </div>
          <p className="mt-2 text-prose text-fg-muted">
            {effect.tone} reminders · priority ×{effect.priority}
            {data.settings.apply_effects ? "" : " (not switched on)"}
          </p>
        </fieldset>

        <label className="block text-prose font-semibold text-fg">
          Reason
          <textarea
            className="field mt-2"
            rows={2}
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label className="block text-prose font-semibold text-fg">
          Until
          <input
            type="date"
            className="field mt-2"
            min={tomorrow}
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>

        {save.isError ? (
          <p role="alert" className="text-prose text-danger">
            {featureErrorMessage(save.error, "Couldn't save that. Please try again.")}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <AppButton variant="secondary" onClick={onClose}>
            Cancel
          </AppButton>
          <AppButton
            loading={save.isPending}
            disabled={!reason.trim() || until < tomorrow}
            onClick={() => save.mutate()}
          >
            Save override
          </AppButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
