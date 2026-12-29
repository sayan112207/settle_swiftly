import { getPublicEnv } from "@/lib/env.public";
import { DEFAULT_SETTINGS, type Grade, type GradeSettings } from "@/lib/payer-grades/rules";
import { payerGradesSchema, type PayerGrades } from "@/lib/schemas/payer-grades";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";
import { sampleGrades } from "@/lib/services/payer-grades.mocks";

/** Client access to payer grades. */

export type { AccountGrade, GradeOverride, PayerGrades } from "@/lib/schemas/payer-grades";

const SOON = "Payer grades are coming soon.";

export const payerGradesKey = ["payer-grades"] as const;

let store: PayerGrades | null = null;
/** The in-memory stand-in the mock build reads and writes. */
const mock = () =>
  (store ??= {
    today: new Date().toISOString().slice(0, 10),
    settings: structuredClone(DEFAULT_SETTINGS),
    accounts: sampleGrades(),
  });

/** `GET /payer-grades` */
export async function getPayerGrades(): Promise<PayerGrades> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(mock());
  }
  return payerGradesSchema.parse(await featureRequest("/payer-grades", {}, SOON));
}

/** One write: to the API, or to the sample data in a mock build. */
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
