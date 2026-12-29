import { z } from "zod";

import { getPublicEnv } from "@/lib/env.public";
import { DEFAULT_SETTINGS, type Grade, type GradeSettings } from "@/lib/payer-grades/rules";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";
import { sampleGrades } from "@/lib/services/payer-grades.mocks";

/**
 * Client access to payer grades. The API does not exist yet, so a live build
 * reports "not available": Accounts stays as it is and Settings says coming soon.
 */

const SOON = "Payer grades are coming soon.";
const grade = z.enum(["A", "B", "C", "D"]);
const effect = z.object({
  tone: z.enum(["Gentle", "Standard", "Firm"]),
  priority: z.number(),
  limit_months: z.number(),
  discount: z.boolean(),
});

const accountGradeSchema = z.object({
  account_id: z.string(),
  weighted_days_late: z.number(),
  simple_days_late: z.number(),
  paid_invoices: z.number(),
  oldest_open_overdue_days: z.number(),
  broken_promises: z.number(),
  /** Last month's letter; null for a first grade. */
  previous_grade: grade.nullable(),
  monthly_billing: z.string(),
  recent: z.array(z.object({ number: z.string(), days_late: z.number() })),
  history: z.array(
    z.object({ date: z.string(), grade: grade.or(z.literal("New")), note: z.string() }),
  ),
  override: z.object({ grade, reason: z.string(), until: z.string() }).nullable(),
});

const payerGradesSchema = z.object({
  settings: z.object({
    max_days: z.object({ A: z.number(), B: z.number(), C: z.number() }),
    effects: z.object({ A: effect, B: effect, C: effect, D: effect }),
    min_invoices: z.number(),
    lookback_months: z.number(),
  }),
  accounts: z.array(accountGradeSchema),
});

export type AccountGrade = z.infer<typeof accountGradeSchema>;
export type PayerGrades = z.infer<typeof payerGradesSchema>;
export type GradeOverride = NonNullable<AccountGrade["override"]>;

export const payerGradesKey = ["payer-grades"] as const;

let store: PayerGrades | null = null;
const mock = () =>
  (store ??= { settings: structuredClone(DEFAULT_SETTINGS), accounts: sampleGrades() });

/** `GET /payer-grades` */
export async function getPayerGrades(): Promise<PayerGrades> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(mock());
  }
  return payerGradesSchema.parse(await featureRequest("/payer-grades", {}, SOON));
}

async function put(path: string, payload: unknown, change: () => void) {
  if (!getPublicEnv().useAccountsMocks) {
    await featureWrite(path, "PUT", payload, SOON);
    return;
  }
  await mockDelay();
  change();
}

/** `PUT /payer-grades/settings` */
export function saveGradeSettings(settings: GradeSettings) {
  return put("/payer-grades/settings", settings, () => {
    mock().settings = structuredClone(settings);
  });
}

/** `PUT /accounts/{id}/grade-override`; `null` removes it. */
export function setGradeOverride(
  accountId: string,
  override: { grade: Grade; reason: string; until: string } | null,
) {
  return put(`/accounts/${accountId}/grade-override`, { override }, () => {
    const account = mock().accounts.find((a) => a.account_id === accountId);
    if (account) account.override = override;
  });
}
