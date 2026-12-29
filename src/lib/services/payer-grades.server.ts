/**
 * Payer grades on the server: reads a client's invoices, runs the rules in
 * `payer-grades/rules.ts`, and records one result per account per month.
 */

import {
  DEFAULT_SETTINGS,
  gradeFor,
  gradeInputs,
  monthlyGrade,
  worse,
  type GradeEffect,
  type GradeInvoice,
  type GradeOrNew,
  type GradeSettings,
} from "@/lib/payer-grades/rules";
import {
  gradeOverrideBodySchema,
  gradeSettingsBodySchema,
  type AccountGrade,
  type PayerGrades,
} from "@/lib/schemas/payer-grades";
import {
  ApiError,
  fetchAllPages,
  resolveCaller,
  validationError,
  type Caller,
  type Supabase,
} from "@/lib/services/api.server";
import { todayInTimezone, type IsoDate } from "@/lib/services/dashboard-rules";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import type { Json } from "@/lib/supabase/types.gen";

type InvoiceRow = {
  account_id: string;
  status: GradeInvoice["status"];
  amount: number;
  notes_net: number;
  due_date: string;
  updated_at: string;
  disputed_at: string | null;
  last_promise_broken_at: string | null;
  payments: { amount: number; paid_on: string }[];
};

/** The first day of the month `today` falls in. */
const monthOf = (today: IsoDate) => `${today.slice(0, 7)}-01`;

/** The org's settings, or the defaults until someone saves their own. */
async function loadSettings(supabase: Supabase, orgId: string) {
  const { data, error } = await supabase
    .from("payer_grade_settings")
    .select("*")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { settings: DEFAULT_SETTINGS, changedAt: null };
  const settings: GradeSettings = {
    ...DEFAULT_SETTINGS,
    max_days: { A: data.max_a, B: data.max_b, C: data.max_c },
    effects: data.effects as unknown as GradeSettings["effects"],
    apply_effects: data.apply_effects,
  };
  return { settings, changedAt: data.updated_at };
}

/** Every live account's figures and recorded history, for one org. */
async function loadGrades(supabase: Supabase, orgId: string, today: IsoDate) {
  const { settings, changedAt } = await loadSettings(supabase, orgId);
  const month = monthOf(today);
  const [accounts, invoices, snapshots, overrides] = await Promise.all([
    fetchAllPages((from, to) =>
      supabase
        .from("accounts")
        .select("id")
        .eq("org_id", orgId)
        .is("archived_at", null)
        .order("id")
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      supabase
        .from("invoices")
        .select(
          "account_id, status, amount, notes_net, due_date, updated_at, disputed_at, " +
            "last_promise_broken_at, payments(amount, paid_on)",
        )
        .eq("org_id", orgId)
        .eq("currency", "INR")
        .in("status", ["open", "partially_paid", "paid", "written_off"])
        .order("id")
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      supabase
        .from("account_grades")
        .select("account_id, run_month, grade, calculated_grade, computed_at")
        .eq("org_id", orgId)
        // A year and a bit: the job writes monthly, so the latest is well inside it.
        .gte("run_month", `${Number(today.slice(0, 4)) - 1}-${today.slice(5, 7)}-01`)
        .order("run_month", { ascending: false })
        .order("account_id")
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      supabase
        .from("account_grade_overrides")
        .select("account_id, grade, reason, until")
        .eq("org_id", orgId)
        .is("removed_at", null)
        .gte("until", today)
        .order("account_id")
        .range(from, to),
    ),
  ]);

  const byAccount = new Map<string, GradeInvoice[]>();
  for (const row of invoices as unknown as InvoiceRow[]) {
    const list = byAccount.get(row.account_id) ?? [];
    list.push({
      ...row,
      // What the client actually owes on it, after credit and debit notes.
      amount: Number(row.amount) + Number(row.notes_net),
      updated_on: row.updated_at.slice(0, 10),
      disputed: row.disputed_at !== null,
      payments: row.payments.map((p) => ({ amount: Number(p.amount), paid_on: p.paid_on })),
    });
    byAccount.set(row.account_id, list);
  }

  const rows = accounts.map(({ id }) => {
    const own = snapshots.filter((s) => s.account_id === id);
    const latest = own[0];
    // Bands edited since that run: it was measured against different ones.
    const current = latest && !(changedAt && changedAt > latest.computed_at) ? latest : null;
    const override = overrides.find((o) => o.account_id === id);
    const account: AccountGrade = {
      account_id: id,
      ...gradeInputs(byAccount.get(id) ?? [], today, settings.lookback_months),
      held_grade: (current?.grade as GradeOrNew | undefined) ?? null,
      previous_grade:
        (own.find((s) => s.run_month < month)?.grade as GradeOrNew | undefined) ?? null,
      override: override
        ? {
            grade: override.grade as "A" | "B" | "C" | "D",
            reason: override.reason,
            until: override.until,
          }
        : null,
    };
    return {
      account,
      recordedThisMonth: latest?.run_month === month,
      last: current
        ? {
            grade: current.grade as GradeOrNew,
            calculated: current.calculated_grade as GradeOrNew,
          }
        : null,
    };
  });

  return { settings, rows };
}

/** The letter in force for one loaded account. */
function inForce(account: AccountGrade, settings: GradeSettings): GradeOrNew {
  if (account.override) return account.override.grade;
  const calculated = gradeFor(account, settings).grade;
  return account.held_grade ? worse(calculated, account.held_grade) : calculated;
}

/** Each live account's letter in force and oldest open overdue invoice. */
export async function gradesByAccount(supabase: Supabase, orgId: string, today: IsoDate) {
  const { settings, rows } = await loadGrades(supabase, orgId, today);
  return new Map(
    rows.map(({ account }) => [
      account.account_id,
      {
        grade: inForce(account, settings),
        oldest_overdue_days: account.oldest_open_overdue_days,
      },
    ]),
  );
}

/** `GET /api/v1/payer-grades` */
export async function buildPayerGrades(): Promise<PayerGrades> {
  const caller = await resolveCaller();
  const today = todayInTimezone(caller.timezone);
  const { settings, rows } = await loadGrades(caller.supabase, caller.orgId, today);
  return { today, settings, accounts: rows.map((r) => r.account) };
}

/** The signed-in caller, refused unless they are an owner or admin. */
async function requireAdmin(): Promise<Caller> {
  const caller = await resolveCaller();
  const { data, error } = await caller.supabase
    .from("org_members")
    .select("role")
    .eq("org_id", caller.orgId)
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (error) throw error;
  if (data?.role !== "owner" && data?.role !== "admin") {
    throw new ApiError(403, "forbidden", "Only owners and admins can change payer grades.");
  }
  return caller;
}

/** `PUT /api/v1/payer-grades/settings` */
export async function saveGradeSettings(body: unknown): Promise<void> {
  const parsed = gradeSettingsBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { supabase, orgId } = await requireAdmin();
  const { max_days, effects, apply_effects } = parsed.data;
  const { settings } = await loadSettings(supabase, orgId);
  const bandsChanged = JSON.stringify(settings.max_days) !== JSON.stringify(max_days);
  const { data: existing, error: readError } = await supabase
    .from("payer_grade_settings")
    .select("updated_at")
    .eq("org_id", orgId)
    .maybeSingle();
  if (readError) throw readError;
  const { error } = await supabase.from("payer_grade_settings").upsert({
    org_id: orgId,
    max_a: max_days.A,
    max_b: max_days.B,
    max_c: max_days.C,
    effects: effects as unknown as Json,
    apply_effects,
    // Only a band change sets recorded grades aside (see `loadGrades`).
    updated_at: bandsChanged
      ? new Date().toISOString()
      : (existing?.updated_at ?? new Date(0).toISOString()),
  });
  if (error) throw error;
}

/** `PUT /api/v1/accounts/{id}/grade-override` */
export async function setGradeOverride(accountId: string, body: unknown): Promise<void> {
  const parsed = gradeOverrideBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { supabase, orgId, timezone } = await requireAdmin();
  const { override } = parsed.data;
  if (override && override.until <= todayInTimezone(timezone)) {
    throw new ApiError(422, "validation_error", "Pick an end date in the future.");
  }

  const { data: account, error: accountError } = await supabase
    .from("accounts")
    .select("id")
    .eq("org_id", orgId)
    .eq("id", accountId)
    .maybeSingle();
  if (accountError) throw accountError;
  if (!account) throw new ApiError(404, "not_found", "We couldn't find that account.");

  const removed = await supabase
    .from("account_grade_overrides")
    .update({ removed_at: new Date().toISOString() })
    .eq("account_id", accountId)
    .is("removed_at", null);
  if (removed.error) throw removed.error;
  if (!override) return;

  const { error } = await supabase
    .from("account_grade_overrides")
    .insert({ org_id: orgId, account_id: accountId, ...override });
  if (error) throw error;
}

/**
 * The monthly run. Writes a row only for accounts with none this month, so it
 * is safe to call daily. One org failing doesn't stop the others.
 */
export async function recalculateGrades(now: Date = new Date()) {
  const supabase = getAdminSupabase();
  const result = { recorded: 0, errors: [] as string[] };
  const orgs = await fetchAllPages((from, to) =>
    supabase.from("orgs").select("id, timezone").order("id").range(from, to),
  );
  for (const org of orgs) {
    try {
      const today = todayInTimezone(org.timezone, now);
      const { settings, rows } = await loadGrades(supabase, org.id, today);
      const inserts = rows
        .filter((r) => !r.recordedThisMonth)
        .map(({ account, last }) => {
          const calculated = gradeFor(account, settings).grade;
          return {
            org_id: org.id,
            account_id: account.account_id,
            run_month: monthOf(today),
            grade: monthlyGrade(calculated, last),
            calculated_grade: calculated,
            weighted_days_late: account.weighted_days_late,
            invoices_counted: account.paid_invoices,
            broken_promises: account.broken_promises,
            oldest_overdue_days: account.oldest_open_overdue_days,
          };
        });
      if (inserts.length === 0) continue;
      const { error } = await supabase
        .from("account_grades")
        .upsert(inserts, { onConflict: "account_id,run_month", ignoreDuplicates: true });
      if (error) throw error;
      result.recorded += inserts.length;
    } catch (error) {
      console.error(`[grades] org ${org.id}`, error);
      result.errors.push(`org ${org.id}`);
    }
  }
  return result;
}

/**
 * Each graded account's tone and priority, for the chase scheduler and queue.
 * Empty when the org hasn't turned effects on, and on any failure: grades must
 * never stop a reminder going out.
 */
export async function loadGradeEffects(
  supabase: Supabase,
  orgId: string,
  today: IsoDate,
): Promise<Map<string, GradeEffect>> {
  const effects = new Map<string, GradeEffect>();
  try {
    if (!(await loadSettings(supabase, orgId)).settings.apply_effects) return effects;
    const { settings, rows } = await loadGrades(supabase, orgId, today);
    for (const { account } of rows) {
      const grade = inForce(account, settings);
      if (grade !== "New") effects.set(account.account_id, settings.effects[grade]);
    }
  } catch (error) {
    console.error(`[grades] effects skipped for org ${orgId}`, error);
  }
  return effects;
}
