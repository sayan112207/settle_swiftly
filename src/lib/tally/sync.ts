/**
 * One sync pass against one Tally company: which requests to send, in what
 * order, and the batches they produce. The transport is injected, so this runs
 * the same against the real connector and against fixtures in tests.
 *
 * Order matters. Ledgers come first, in their own batch, so every account
 * exists before an invoice names it. Vouchers follow; the voucher cursor only
 * moves on the last batch, so a pass that fails half-way is simply repeated.
 */

import { emptyBatch, type TallyBatch, type TallySkip } from "@/lib/tally/batch";
import {
  addDays,
  findDeletedVouchers,
  mapLedgers,
  mapOutstandingBills,
  mapVouchers,
  parseVoucherGuids,
} from "@/lib/tally/map";
import {
  ledgersRequest,
  outstandingBillsRequest,
  voucherGuidsRequest,
  vouchersRequest,
} from "@/lib/tally/requests";

/** Sends one XML request to Tally and returns its reply. */
export type TallyTransport = (xml: string) => Promise<string>;

export type SyncCursors = { ledger: number; voucher: number };

export type SyncPlan = {
  company: string;
  cursors: SyncCursors;
  /** Today in the org's time zone, `YYYY-MM-DD`. */
  today: string;
  /** Override for the financial year start; defaults to India's 1 April. */
  financialYearStart?: string;
};

export type SyncPass = {
  kind: "full" | "incremental";
  batches: TallyBatch[];
  skipped: TallySkip[];
  /** Customer ledgers with bill-wise off, to warn about in Settings. */
  billWiseOff: string[];
};

/** 1 April of the financial year `today` falls in. */
export function indianFinancialYearStart(today: string): string {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return `${month >= 4 ? year : year - 1}-04-01`;
}

/** The last day of the financial year starting `start`. */
export function financialYearEnd(start: string): string {
  const [year, month, day] = start.split("-").map(Number) as [number, number, number];
  return addDays(
    `${year + 1}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    -1,
  );
}

/** Calendar-month windows covering `from`..`to`, clipped to both ends. */
export function monthWindows(from: string, to: string): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  let cursor = from;
  while (cursor <= to) {
    const [y, m] = cursor.split("-").map(Number) as [number, number];
    const nextMonth = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    const end = addDays(nextMonth, -1);
    windows.push({ from: cursor, to: end < to ? end : to });
    cursor = nextMonth;
  }
  return windows;
}

/**
 * Pulls what changed in Tally since the cursors.
 *
 * - **First sync** (voucher cursor 0): every customer ledger; open bills dated
 *   before this financial year from the Bills Receivable report; then this
 *   year's vouchers a month at a time, so a large book doesn't time out.
 * - **Incremental**: ledgers and vouchers altered since the cursors, in one
 *   request each. The alteration filter keeps the replies small.
 */
export async function pullTally(transport: TallyTransport, plan: SyncPlan): Promise<SyncPass> {
  const firstSync = plan.cursors.voucher === 0;
  const yearStart = plan.financialYearStart ?? indianFinancialYearStart(plan.today);
  const yearEnd = financialYearEnd(yearStart);
  const pass: SyncPass = {
    kind: firstSync ? "full" : "incremental",
    batches: [],
    skipped: [],
    billWiseOff: [],
  };

  const ledgers = mapLedgers(
    await transport(ledgersRequest(plan.company, plan.cursors.ledger)),
    plan.cursors.ledger,
  );
  pass.billWiseOff = ledgers.billWiseOff;
  pass.batches.push({
    ...emptyBatch(),
    accounts: ledgers.accounts,
    cursors: { ledger: ledgers.maxAlterId },
  });

  if (firstSync) {
    const older = mapOutstandingBills(
      await transport(outstandingBillsRequest(plan.company)),
      yearStart,
    );
    if (older.length > 0) pass.batches.push({ ...emptyBatch(), invoices: older });
  }

  const windows = firstSync ? monthWindows(yearStart, yearEnd) : [{ from: yearStart, to: yearEnd }];
  let voucherCursor = plan.cursors.voucher;
  for (const window of windows) {
    const vouchers = mapVouchers(
      await transport(vouchersRequest(plan.company, window, plan.cursors.voucher)),
      plan.cursors.voucher,
    );
    voucherCursor = Math.max(voucherCursor, vouchers.maxAlterId);
    pass.skipped.push(...vouchers.skipped);
    if (
      vouchers.invoices.length +
        vouchers.payments.length +
        vouchers.voided.length +
        vouchers.projected.length >
      0
    ) {
      // A voucher's bills all land in one batch, with its GUID in `projected`.
      pass.batches.push({
        ...emptyBatch(),
        invoices: vouchers.invoices,
        payments: vouchers.payments,
        voided: vouchers.voided,
        projected: vouchers.projected,
      });
    }
  }

  // The voucher cursor rides on the last batch: only a pass that lands whole
  // moves it.
  const last = pass.batches.at(-1)!;
  last.cursors = { ...last.cursors, voucher: voucherCursor };
  return pass;
}

/**
 * The weekly reconcile: voucher GUIDs we hold for this financial year that
 * Tally no longer has. Returned as a batch that voids them.
 */
export async function reconcileTally(
  transport: TallyTransport,
  plan: { company: string; today: string; financialYearStart?: string; known: Iterable<string> },
): Promise<TallyBatch> {
  const yearStart = plan.financialYearStart ?? indianFinancialYearStart(plan.today);
  const present = parseVoucherGuids(
    await transport(
      voucherGuidsRequest(plan.company, { from: yearStart, to: financialYearEnd(yearStart) }),
    ),
  );
  return { ...emptyBatch(), voided: findDeletedVouchers(plan.known, present) };
}
