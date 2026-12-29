import { z } from "zod";

import { GRADES, settingsProblem } from "@/lib/payer-grades/rules";

/** The payer grade API's wire shapes, shared by the screens and the server. */

const grade = z.enum(GRADES);
const gradeOrNew = grade.or(z.literal("New"));
const effect = z.object({
  tone: z.enum(["Gentle", "Standard", "Firm"]),
  priority: z.number().positive().max(5),
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const gradeSettingsSchema = z.object({
  max_days: z.object({ A: z.number().int(), B: z.number().int(), C: z.number().int().max(3650) }),
  effects: z.object({ A: effect, B: effect, C: effect, D: effect }),
  apply_effects: z.boolean(),
  min_invoices: z.number().int(),
  lookback_months: z.number().int(),
});

/** `PUT /payer-grades/settings` */
export const gradeSettingsBodySchema = gradeSettingsSchema.superRefine((value, ctx) => {
  const problem = settingsProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** `PUT /accounts/{id}/grade-override`; `null` removes it. */
export const gradeOverrideBodySchema = z.object({
  override: z
    .object({
      grade,
      reason: z.string().trim().min(1, "Add a reason.").max(200),
      until: day,
    })
    .nullable(),
});

export const accountGradeSchema = z.object({
  account_id: z.string(),
  weighted_days_late: z.number(),
  paid_invoices: z.number(),
  oldest_open_overdue_days: z.number(),
  broken_promises: z.number(),
  /** The last monthly run's letter, which an improvement has to wait to beat. */
  held_grade: gradeOrNew.nullable(),
  /** The month before this one, for the movement arrow. */
  previous_grade: gradeOrNew.nullable(),
  override: z.object({ grade, reason: z.string(), until: day }).nullable(),
});

export const payerGradesSchema = z.object({
  /** Today in the org's timezone, which is when an override ends. */
  today: day,
  settings: gradeSettingsSchema,
  accounts: z.array(accountGradeSchema),
});

export type AccountGrade = z.infer<typeof accountGradeSchema>;
export type PayerGrades = z.infer<typeof payerGradesSchema>;
export type GradeOverride = NonNullable<AccountGrade["override"]>;
