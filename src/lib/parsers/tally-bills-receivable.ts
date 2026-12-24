import { normalizeMoney, parseRows, type ParsedInvoiceRow } from "@/lib/parsers/invoice-import";

/**
 * Reads TallyPrime's **Bills Receivable** report, exported as
 * "ASCII (Comma delimited)" or pasted from it.
 *
 * Tally's report export is not a clean table. It opens with a preamble (company
 * name, address, report title, period), its column header can span two rows
 * ("Pending" over "Amount", "Overdue" over "by days"), amounts can carry a
 * `Dr`/`Cr` suffix, dates are written `1-Apr-26`, and it ends with a total row.
 * This parser finds the header wherever it sits and turns every open bill into
 * the same `ParsedInvoiceRow` the generic import produces, so the existing
 * draft review and validation apply unchanged.
 *
 * Unverified against a live export: the column names below come from the
 * report as TallyPrime shows it. Confirm them against a real export before this
 * ships, and add any variant to `TALLY_HEADERS`.
 */

/** A bill the parser chose not to import, with the reason shown to the user. */
export type SkippedTallyRow = { line: number; reason: string };

export type TallyImportResult = {
  rows: ParsedInvoiceRow[];
  skipped: SkippedTallyRow[];
};

type TallyField = "date" | "ref" | "party" | "pending" | "due";

/** Header text per column, after lowercasing and joining a two-row header with a space. */
const TALLY_HEADERS: Record<TallyField, readonly string[]> = {
  date: ["date", "bill date"],
  ref: ["ref. no.", "ref no.", "ref no", "ref. no", "reference", "bill no.", "bill ref."],
  party: ["party's name", "partys name", "party name", "party"],
  pending: ["pending amount", "pending", "amount pending", "pending amt."],
  due: ["due on", "due date", "due"],
};

/** Rows that summarise rather than describe a bill. */
const TOTAL_LABELS = new Set(["total", "grand total", "sub total", "subtotal"]);

/** How far down the export the header may sit (company preamble + title + period). */
const HEADER_SEARCH_ROWS = 20;

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

/**
 * True when the text looks like a Tally Bills Receivable export: it has a
 * header with a party column and a pending-amount column within the first
 * rows. Cheap enough to call before choosing a parser.
 */
export function looksLikeTallyBillsReceivable(input: string, delimiter: "," | "\t"): boolean {
  try {
    return findHeader(parseRows(input, delimiter)) !== null;
  } catch {
    return false;
  }
}

/**
 * Parses a Tally Bills Receivable export into invoice rows.
 *
 * - **Amount** is the bill's *pending* amount, i.e. what is still owed, not
 *   the original invoice total. Tally's report has no gross column.
 * - **Credit balances** (`Cr`, or negative) are advances or excess payments,
 *   not invoices to chase, so they are skipped and reported.
 * - **"On Account"** entries and rows with no reference can't be chased by
 *   number, so they are skipped and reported.
 * - A bill with no due date is due on its bill date, which is what Tally
 *   means when no credit period is set.
 *
 * Throws when no Tally header is found, so the caller can fall back to the
 * generic importer's error.
 */
export function parseTallyBillsReceivable(input: string, delimiter: "," | "\t"): TallyImportResult {
  const rows = parseRows(input, delimiter);
  const header = findHeader(rows);
  if (!header) {
    throw new Error("This doesn't look like a Tally Bills Receivable export.");
  }

  const result: TallyImportResult = { rows: [], skipped: [] };
  for (let index = header.firstDataRow; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.every((value) => value.trim() === "")) continue;
    const line = index + 1;
    const read = (field: TallyField) => {
      const column = header.columns[field];
      return column === -1 ? "" : (row[column] ?? "").trim();
    };

    const party = read("party");
    const ref = read("ref");
    if (TOTAL_LABELS.has(party.toLowerCase()) || TOTAL_LABELS.has(ref.toLowerCase())) continue;
    if (party === "" && ref === "") continue;

    if (ref === "" || ref.toLowerCase() === "on account") {
      result.skipped.push({ line, reason: 'No bill reference (an "On Account" amount).' });
      continue;
    }
    if (party === "") {
      result.skipped.push({ line, reason: `Bill ${ref} has no party name.` });
      continue;
    }

    const pending = readTallyAmount(read("pending"));
    if (pending === null) {
      result.skipped.push({ line, reason: `Bill ${ref} has an amount we couldn't read.` });
      continue;
    }
    if (pending.credit) {
      result.skipped.push({
        line,
        reason: `Bill ${ref} is a credit balance (an advance or excess payment), not an invoice.`,
      });
      continue;
    }

    const issueDate = readTallyDate(read("date"));
    // Blank means due on the bill date. Anything else that isn't a date stays
    // blank, so the draft is flagged for a person to fix rather than saved
    // with the bill date as its due date.
    const dueCell = read("due").trim();
    const dueDate = dueCell === "" ? issueDate : readTallyDate(dueCell);
    result.rows.push({
      account: party,
      invoice_number: ref,
      amount: pending.amount,
      issue_date: issueDate,
      due_date: dueDate,
    });
  }
  return result;
}

type HeaderMatch = { columns: Record<TallyField, number>; firstDataRow: number };

/**
 * Finds the column header in the first `HEADER_SEARCH_ROWS` rows. A header may
 * span two rows; when the row under a candidate has no dates, its cells are
 * appended to the candidate's ("Pending" + "Amount" → "pending amount").
 */
function findHeader(rows: string[][]): HeaderMatch | null {
  const limit = Math.min(rows.length, HEADER_SEARCH_ROWS);
  for (let index = 0; index < limit; index += 1) {
    const single = rows[index]!.map(normalizeHeaderCell);
    const next = rows[index + 1];
    const joinable = next !== undefined && !next.some((value) => readTallyDate(value) !== "");
    const joined = joinable
      ? single.map((value, column) => normalizeHeaderCell(`${value} ${next[column] ?? ""}`))
      : single;

    for (const [cells, consumed] of [
      [joined, joinable ? 2 : 1],
      [single, 1],
    ] as const) {
      const columns = matchColumns(cells);
      if (columns) return { columns, firstDataRow: index + consumed };
    }
  }
  return null;
}

/** Column index per field, or `null` when the party, reference or pending column is missing. */
function matchColumns(cells: readonly string[]): Record<TallyField, number> | null {
  const find = (field: TallyField) =>
    cells.findIndex((cell) => TALLY_HEADERS[field].includes(cell));
  const columns: Record<TallyField, number> = {
    date: find("date"),
    ref: find("ref"),
    party: find("party"),
    pending: find("pending"),
    due: find("due"),
  };
  if (columns.party === -1 || columns.ref === -1 || columns.pending === -1) return null;
  return columns;
}

/** Lowercases, trims and collapses whitespace in a header cell. */
function normalizeHeaderCell(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Reads a Tally amount cell: `1,18,000.00 Dr`, `118000`, `(2,000.00)`,
 * `-2000 Cr`. Returns the absolute amount as a decimal string and whether it is
 * a credit balance, or `null` when the cell holds no number.
 */
export function readTallyAmount(value: string): { amount: string; credit: boolean } | null {
  let text = value.trim();
  if (text === "") return null;
  let credit = false;
  const suffix = /\s*(dr|cr)\.?$/i.exec(text);
  if (suffix) {
    credit = suffix[1]!.toLowerCase() === "cr";
    text = text.slice(0, suffix.index).trim();
  }
  if (/^\(.*\)$/.test(text)) {
    credit = true;
    text = text.slice(1, -1);
  }
  // A minus is a credit, never a flip: Tally shows a credit as "-2000 Cr" as
  // well as "-2000" or "2000 Cr".
  if (text.startsWith("-")) {
    credit = true;
    text = text.slice(1);
  }
  const amount = normalizeMoney(text);
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) === 0) return null;
  return { amount, credit };
}

/**
 * Reads a Tally date cell into `YYYY-MM-DD`: `1-Apr-26`, `01-Apr-2026`,
 * `1-April-2026`, `01/04/2026` (day first) or ISO. Returns `""` when the cell
 * holds no date. Two-digit years are 20xx: Tally data predating 2000 isn't a
 * collections case.
 */
export function readTallyDate(value: string): string {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  const named = /^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]*(\d{2}|\d{4})$/.exec(text);
  if (named) {
    const month = MONTHS[named[2]!.slice(0, 3).toLowerCase()];
    if (!month) return "";
    return `${fullYear(named[3]!)}-${month}-${named[1]!.padStart(2, "0")}`;
  }

  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (numeric) {
    return `${fullYear(numeric[3]!)}-${numeric[2]!.padStart(2, "0")}-${numeric[1]!.padStart(2, "0")}`;
  }
  return "";
}

/** `26` → `2026`; a four-digit year passes through. */
function fullYear(year: string): string {
  return year.length === 2 ? `20${year}` : year;
}
