/**
 * Plans a Zoho Books sync pass and yields batches as it reads them, so the
 * caller can apply each one before the next call. A pass cut short (call
 * budget, daily limit, an error) keeps everything applied so far, and the
 * cursors in those batches say where the next pass picks up.
 *
 * Per object (contacts, then invoices):
 * - First sync ("backfill"): page through everything relevant, saving the page
 *   reached in each batch. When the last page is done, `modified_since`
 *   becomes the time the backfill started.
 * - After that: everything modified since the cursor. After a complete read
 *   the cursor becomes the pass's start less a few minutes (for clock skew
 *   between us and Zoho, and writes Zoho hadn't committed yet). Zoho can't sort
 *   by modification time, so the cursor is only written with the last page;
 *   applying a record twice changes nothing.
 *
 * Invoices backfill in two phases: every unpaid invoice whatever its age, then
 * every invoice dated from the start of last financial year (paid ones too,
 * which give each customer a payment history).
 */
import type { ZohoBackfill, ZohoBatch } from "./batch";
import type { ZohoClient } from "./client";
import { mapContacts, mapInvoices, toZohoTime } from "./map";

/** How far behind the pass's start the next cursor is set. */
export const OVERLAP_MS = 5 * 60 * 1000;

/** Pages read per object per pass, so one pass stays short. */
export const MAX_PAGES_PER_PASS = 25;

export type ZohoCursor = { modified_since: string | null; backfill: ZohoBackfill | null };
export type ZohoCursors = { contacts: ZohoCursor; invoices: ZohoCursor };

type InvoicePhase = { name: string; params: Record<string, string> };

/** The invoice backfill phases, in order. */
export function invoicePhases(recentFrom: string): InvoicePhase[] {
  return [
    {
      name: "unpaid",
      params: { filter_by: "Status.Unpaid", sort_column: "created_time", sort_order: "A" },
    },
    {
      name: "recent",
      params: {
        filter_by: "Status.All",
        date_start: recentFrom,
        sort_column: "created_time",
        sort_order: "A",
      },
    },
  ];
}

/** 1 April of the financial year before the one `today` falls in. */
export function previousFinancialYearStart(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const fyStart = month >= 4 ? year : year - 1;
  return `${fyStart - 1}-04-01`;
}

/** The modified-since filter for an incremental read. */
function sinceParam(cursor: string): string {
  return toZohoTime(new Date(cursor));
}

/** One sync pass. Yields a batch per page read. */
export async function* pullZoho(
  client: ZohoClient,
  input: { cursors: ZohoCursors; today: string; startedAt: Date; maxPages?: number },
): AsyncGenerator<ZohoBatch> {
  const maxPages = input.maxPages ?? MAX_PAGES_PER_PASS;
  const started = input.startedAt.toISOString();
  // Where the next incremental read starts once this one completes.
  const next = new Date(input.startedAt.getTime() - OVERLAP_MS).toISOString();

  // Contacts -----------------------------------------------------------------
  const contacts = input.cursors.contacts;
  if (contacts.modified_since === null || contacts.backfill !== null) {
    const backfill = contacts.backfill ?? { phase: "all", page: 1, started };
    let page = backfill.page;
    for (let read = 0; read < maxPages; read += 1) {
      const { items, hasMore } = await client.page(
        "/contacts",
        "contacts",
        { filter_by: "Status.All" },
        page,
      );
      const { accounts } = mapContacts(items);
      yield {
        accounts,
        cursors: {
          contacts: hasMore
            ? { backfill: { ...backfill, page: page + 1 } }
            : {
                modified_since: new Date(Date.parse(backfill.started) - OVERLAP_MS).toISOString(),
                backfill: null,
              },
        },
      };
      if (!hasMore) break;
      page += 1;
    }
  } else {
    for (let page = 1; page <= maxPages; page += 1) {
      const { items, hasMore } = await client.page(
        "/contacts",
        "contacts",
        { filter_by: "Status.All", last_modified_time: sinceParam(contacts.modified_since) },
        page,
      );
      yield {
        accounts: mapContacts(items).accounts,
        ...(!hasMore ? { cursors: { contacts: { modified_since: next } } } : {}),
      };
      if (!hasMore) break;
    }
  }

  // Invoices -----------------------------------------------------------------
  const invoices = input.cursors.invoices;
  if (invoices.modified_since === null || invoices.backfill !== null) {
    const phases = invoicePhases(previousFinancialYearStart(input.today));
    let state = invoices.backfill ?? { phase: phases[0]?.name ?? "unpaid", page: 1, started };
    let read = 0;
    while (read < maxPages) {
      const index = phases.findIndex((p) => p.name === state.phase);
      const phase = phases[index];
      if (!phase) break;
      const { items, hasMore } = await client.page(
        "/invoices",
        "invoices",
        phase.params,
        state.page,
      );
      read += 1;
      const next = phases[index + 1];
      let cursor: ZohoBatch["cursors"];
      if (hasMore) {
        state = { ...state, page: state.page + 1 };
        cursor = { invoices: { backfill: state } };
      } else if (next) {
        state = { ...state, phase: next.name, page: 1 };
        cursor = { invoices: { backfill: state } };
      } else {
        cursor = {
          invoices: {
            modified_since: new Date(Date.parse(state.started) - OVERLAP_MS).toISOString(),
            backfill: null,
          },
        };
      }
      yield { invoices: mapInvoices(items).invoices, cursors: cursor };
      if (!hasMore && !next) break;
    }
  } else {
    for (let page = 1; page <= maxPages; page += 1) {
      const { items, hasMore } = await client.page(
        "/invoices",
        "invoices",
        { filter_by: "Status.All", last_modified_time: sinceParam(invoices.modified_since) },
        page,
      );
      yield {
        invoices: mapInvoices(items).invoices,
        ...(!hasMore ? { cursors: { invoices: { modified_since: next } } } : {}),
      };
      if (!hasMore) break;
    }
  }
}

/** Pages a reconcile may read; past this it refreshes but doesn't void. */
export const MAX_RECONCILE_PAGES = 150;

/**
 * The weekly reconcile: re-reads every invoice (a safety net for changes the
 * modified-since filter missed), then voids the Zoho invoices we hold that
 * Zoho no longer lists. Voids only after a complete read.
 */
export async function* reconcileZoho(
  client: ZohoClient,
  input: { known: string[]; maxPages?: number },
): AsyncGenerator<ZohoBatch, { complete: boolean; seen: number }> {
  const seen = new Set<string>();
  let unidentified = 0;
  const maxPages = input.maxPages ?? MAX_RECONCILE_PAGES;
  for (let page = 1; page <= maxPages; page += 1) {
    const { items, hasMore } = await client.page(
      "/invoices",
      "invoices",
      { filter_by: "Status.All", sort_column: "created_time", sort_order: "A" },
      page,
    );
    const mapped = mapInvoices(items);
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
