import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { GradeBadge } from "@/components/app/grades/GradeBadge";
import { graded } from "@/components/app/grades/graded";
import { OverrideDialog } from "@/components/app/grades/OverrideDialog";
import { SHELL_RESET } from "@/components/app/SidePanel";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { featureErrorMessage } from "@/lib/services/feature-api";
import {
  payerGradesKey,
  setGradeOverride,
  type AccountGrade,
  type PayerGrades,
} from "@/lib/services/payer-grades";

/** An ISO date as "3 Jan". */
const day = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** The grade letter; click it for the reason and, for admins, the override. */
export function GradePopover({
  account,
  accountName,
  data,
  canEdit,
}: {
  account: AccountGrade;
  accountName: string;
  data: PayerGrades;
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () => setGradeOverride(account.account_id, null),
    onSuccess: () => client.invalidateQueries({ queryKey: payerGradesKey }),
  });
  const { grade, override, why } = graded(account, data);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={`${grade === "New" ? "Not graded yet" : `Grade ${grade}`}: why`}
          className="inline-flex cursor-pointer rounded-lg hover:opacity-75"
        >
          <GradeBadge grade={grade} />
        </PopoverTrigger>
        <PopoverContent align="start" className="app-theme w-72 border-hairline bg-card p-4">
          <div className="app-shell space-y-2 text-left font-normal" style={SHELL_RESET}>
            <p className="tnum text-body font-semibold text-fg">
              {account.paid_invoices === 0
                ? "No paid invoices yet"
                : `Pays ${account.weighted_days_late} days late`}
            </p>
            <p className="text-prose break-words whitespace-normal text-fg-soft">{why}</p>
            <p className="text-prose text-fg-muted">
              {account.paid_invoices} paid invoices counted
              {account.broken_promises > 0 ? ` · ${account.broken_promises} broken promises` : ""}
              {override ? ` · until ${day(override.until)}` : ""}
            </p>
            {canEdit ? (
              <div className="flex gap-1 border-t border-hairline pt-2">
                <AppButton
                  variant="text"
                  className="pl-0"
                  onClick={() => {
                    setOpen(false);
                    setOverriding(true);
                  }}
                >
                  Override
                </AppButton>
                {override ? (
                  <AppButton
                    variant="text"
                    loading={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Remove
                  </AppButton>
                ) : null}
              </div>
            ) : null}
            {remove.isError ? (
              <p role="alert" className="text-prose text-danger">
                {featureErrorMessage(remove.error, "Couldn't remove it. Please try again.")}
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      {overriding ? (
        <OverrideDialog
          accountId={account.account_id}
          accountName={accountName}
          current={grade}
          data={data}
          onClose={() => setOverriding(false)}
        />
      ) : null}
    </>
  );
}
