/**
 * Plans a QuickBooks sync pass and yields batches as it reads them, so the
 * caller can apply each one before the next call. A pass cut short (call
 * budget, an error) keeps everything applied so far, and the cursors in those
 * batches say where the next pass picks up.
 *
 * Per object (customers, invoices, then payments, whose dates need the
 * invoices in place):
 * - First sync ("backfill"): page through everything relevant, saving the page
 *   reached in each batch. When the last page is done, `modified_since`
 *   becomes the time the backfill started.
 * - After that: everything with `MetaData.LastUpdatedTime` since the cursor.
 *   After a complete read the cursor becomes the pass's start less a few
 *   minutes (clock skew, and writes QuickBooks hadn't committed yet). The
 *   cursor is only written with the last page; applying a record twice
 *   changes nothing.
 *
 * Invoices backfill in two phases: every invoice with a balance whatever its
 * age, then every invoice dated from the start of last year (paid ones too,
 * which give each customer a payment history). Payments backfill from the
 * same date.
 */
import type { QuickBooksBackfill, QuickBooksBatch } from "./batch";
import { quoteQuery, type QuickBooksClient } from "./client";
import { mapCustomers, mapInvoices, mapPaymentDates, mapTerms, toQuickBooksTime } from "./map";

/** How far behind the pass's start the next cursor is set. */
export const OVERLAP_MS = 5 * 60 * 1000;

/** Pages read per object per pass, so one pass stays short. */
export const MAX_PAGES_PER_PASS = 20;

export type QuickBooksCursor = {
  modified_since: string | null;
  backfill: QuickBooksBackfill | null;
};
export type QuickBooksCursors = {
  customers: QuickBooksCursor;
  invoices: QuickBooksCursor;
  payments: QuickBooksCursor;
};

type Phase = { name: string; statement: string };
type ObjectKey = keyof QuickBooksCursors;

/** 1 January of the year before `today`'s. */
export function previousYearStart(today: string): string {
  return `${Number(today.slice(0, 4)) - 1}-01-01`;
}

/** The backfill phases for each object, in order. */
export function backfillPhases(recentFrom: string): Record<ObjectKey, Phase[]> {
  const from = quoteQuery(recentFrom);
  return {
    customers: [{ name: "all", statement: "SELECT * FROM Customer ORDERBY Id" }],
    invoices: [
      { name: "unpaid", statement: "SELECT * FROM Invoice WHERE Balance > '0' ORDERBY Id" },
      { name: "recent", statement: `SELECT * FROM Invoice WHERE TxnDate >= ${from} ORDERBY Id` },
    ],
    payments: [
      { name: "recent", statement: `SELECT * FROM Payment WHERE TxnDate >= ${from} ORDERBY Id` },
    ],
  };
}

/** The incremental statement for an object, from its cursor. */
export function incrementalStatement(object: ObjectKey, since: string): string {
  const entity = { customers: "Customer", invoices: "Invoice", payments: "Payment" }[object];
  const when = quoteQuery(toQuickBooksTime(new Date(since)));
  return `SELECT * FROM ${entity} WHERE MetaData.LastUpdatedTime >= ${when} ORDERBY Id`;
}

const ENTITY: Record<ObjectKey, string> = {
  customers: "Customer",
  invoices: "Invoice",
  payments: "Payment",
};

/** One sync pass. Yields a batch per page read. */
export async function* pullQuickBooks(
  client: QuickBooksClient,
  input: {
    cursors: QuickBooksCursors;
    today: string;
    startedAt: Date;
    homeCurrency: string;
    maxPages?: number;
  },
): AsyncGenerator<QuickBooksBatch> {
  const maxPages = input.maxPages ?? MAX_PAGES_PER_PASS;
  const started = input.startedAt.toISOString();
  // Where the next incremental read starts once this one completes.
  const next = new Date(input.startedAt.getTime() - OVERLAP_MS).toISOString();
  const phases = backfillPhases(previousYearStart(input.today));

  // Payment terms, read once and only when a customer uses one we don't know.
  let terms = new Map<string, number>();
  let termsRead = false;
  const toBatchPart = async (object: ObjectKey, items: unknown[]): Promise<QuickBooksBatch> => {
    if (object === "customers") {
      let page = mapCustomers(items, terms);
      if (page.unknownTerms.length > 0 && !termsRead) {
        termsRead = true;
        terms = mapTerms(await client.query("SELECT * FROM Term MAXRESULTS 1000", "Term"));
        page = mapCustomers(items, terms);
      }
      return { accounts: page.accounts };
    }
    if (object === "invoices") return { invoices: mapInvoices(items, input.homeCurrency).invoices };
    return { payment_dates: mapPaymentDates(items).dates };
  };

  for (const object of ["customers", "invoices", "payments"] as const) {
    const cursor = input.cursors[object];
    const entity = ENTITY[object];

    if (cursor.modified_since === null || cursor.backfill !== null) {
      const list = phases[object];
      let state = cursor.backfill ?? { phase: list[0]?.name ?? "all", page: 1, started };
      for (let read = 0; read < maxPages; read += 1) {
        const index = list.findIndex((p) => p.name === state.phase);
        const phase = list[index];
        if (!phase) break;
        const { items, hasMore } = await client.page(phase.statement, entity, state.page);
        const following = list[index + 1];
        let saved: QuickBooksCursor | { backfill: QuickBooksBackfill };
        if (hasMore) {
          state = { ...state, page: state.page + 1 };
          saved = { backfill: state };
        } else if (following) {
          state = { ...state, phase: following.name, page: 1 };
          saved = { backfill: state };
        } else {
          saved = {
            modified_since: new Date(Date.parse(state.started) - OVERLAP_MS).toISOString(),
            backfill: null,
          };
        }
        yield { ...(await toBatchPart(object, items)), cursors: { [object]: saved } };
        if (!hasMore && !following) break;
      }
    } else {
      const statement = incrementalStatement(object, cursor.modified_since);
      for (let page = 1; page <= maxPages; page += 1) {
        const { items, hasMore } = await client.page(statement, entity, page);
        yield {
          ...(await toBatchPart(object, items)),
          ...(!hasMore ? { cursors: { [object]: { modified_since: next } } } : {}),
        };
        if (!hasMore) break;
      }
    }
  }
}

/** Pages a reconcile may read; past this it refreshes but doesn't void. */
export const MAX_RECONCILE_PAGES = 100;

/**
 * The weekly reconcile: re-reads every invoice (a safety net for changes the
 * LastUpdatedTime filter missed), then voids the QuickBooks invoices we hold
 * that QuickBooks no longer lists. Voids only after a complete read.
 */
export async function* reconcileQuickBooks(
  client: QuickBooksClient,
  input: { known: string[]; homeCurrency: string; maxPages?: number },
): AsyncGenerator<QuickBooksBatch, { complete: boolean; seen: number }> {
  const seen = new Set<string>();
  let unidentified = 0;
  const maxPages = input.maxPages ?? MAX_RECONCILE_PAGES;
  for (let page = 1; page <= maxPages; page += 1) {
    const { items, hasMore } = await client.page(
      "SELECT * FROM Invoice ORDERBY Id",
      "Invoice",
      page,
    );
    const mapped = mapInvoices(items, input.homeCurrency);
    for (const id of mapped.ids) seen.add(id);
    unidentified += mapped.unidentified;
    yield { invoices: mapped.invoices };
    if (!hasMore) {
      // A row without an id could be any known invoice: void nothing this time.
      if (unidentified > 0) return { complete: false, seen: seen.size };
      const voided = input.known.filter((id) => !seen.has(id));
      if (voided.length > 0) yield { voided };
      return { complete: true, seen: seen.size };
    }
  }
  return { complete: false, seen: seen.size };
}
