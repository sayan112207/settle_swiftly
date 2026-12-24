/**
 * Turns TallyPrime's XML responses into batch rows for our tables.
 *
 * Rules applied here, so the SQL side only upserts:
 * - Ledgers become accounts; the ledger's mailing email and phone seed a first
 *   contact; its credit period becomes `term_days`.
 * - Each bill a sales voucher raises (`New Ref`) becomes an invoice. A sales
 *   voucher with no bill allocations (bill-wise off for that ledger) becomes
 *   one invoice numbered by the voucher, due on its date.
 * - Each bill a receipt or credit note settles (`Agst Ref`) becomes a payment.
 *   Advances and On Account amounts are skipped: they settle no invoice.
 * - Cancelled vouchers are reported as voided. Optional (memo) vouchers and
 *   foreign-currency amounts are skipped.
 *
 * UNVERIFIED: the element names follow Tally's documented export format.
 * Replace the fixtures in `fixtures/` with real responses from API Explorer and
 * fix anything that differs before shipping.
 */

import { readTallyDate } from "@/lib/parsers/tally-bills-receivable";
import type {
  TallyBatchAccount,
  TallyBatchInvoice,
  TallyBatchPayment,
  TallySkip,
} from "@/lib/tally/batch";
import { readWriteMarker, writeMarkerTag } from "@/lib/tally/requests";
import {
  absoluteMoney,
  attr,
  findAll,
  hasElement,
  isDebit,
  isForeignAmount,
  list,
  parseTallyXml,
  parseTallyXmlOrdered,
  tallyAmount,
  tallyDate,
  text,
  TallyXmlError,
  yes,
  type XmlNode,
} from "@/lib/tally/xml";

/**
 * Throws when Tally answered with an error instead of data: `<STATUS>0</STATUS>`
 * in the header, a bare error string, or line errors.
 */
export function assertTallyOk(xml: string): XmlNode {
  const trimmed = xml.trim();
  if (!trimmed.startsWith("<")) {
    throw new TallyXmlError(`Tally refused the request: ${trimmed.slice(0, 200) || "no reply"}`);
  }
  const doc = parseTallyXml(trimmed);
  const status = findAll(doc, "HEADER").map((header) => text(header["STATUS"]))[0];
  const lineErrors = findAll(doc, "LINEERROR").map(text).filter(Boolean);
  if (status === "0" || (lineErrors.length > 0 && findAll(doc, "RESPONSE").length === 0)) {
    throw new TallyXmlError(
      `Tally refused the request: ${lineErrors.join("; ") || "unknown error"}`,
    );
  }
  return doc;
}

export type TallyCompany = { name: string; guid: string; startingFrom: string };

/** The companies loaded in Tally. */
export function parseCompanies(xml: string): TallyCompany[] {
  return findAll(assertTallyOk(xml), "COMPANY")
    .map((company) => ({
      name: attr(company, "NAME") || text(company["NAME"]),
      guid: text(company["GUID"]),
      startingFrom: tallyDate(company["STARTINGFROM"]),
    }))
    .filter((company) => company.name !== "" && company.guid !== "");
}

/** The highest `ALTERID` among `nodes`, or `floor` if none is higher. */
function maxAlterId(nodes: XmlNode[], floor: number): number {
  return nodes.reduce((max, node) => {
    const value = Number(text(node["ALTERID"]));
    return Number.isFinite(value) && value > max ? value : max;
  }, floor);
}

/**
 * A credit period as whole days: "30 Days", "30 days", "30". A period given
 * as a date is per bill, not per ledger, so it yields undefined here.
 */
export function creditDays(value: unknown): number | undefined {
  const match = /^(\d{1,4})(?:\s*days?)?$/i.exec(text(value));
  if (!match) return undefined;
  const days = Number(match[1]);
  return days > 0 ? days : undefined;
}

/** ISO date plus `days`. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * A bill's due date: its credit period as days after the bill date, or as an
 * explicit date; the bill date itself when neither is set.
 */
export function billDueDate(issueDate: string, creditPeriod: unknown): string {
  const node = creditPeriod as XmlNode | undefined;
  const raw = text(creditPeriod) || (node && typeof node === "object" ? attr(node, "P") : "");
  const days = creditDays(raw);
  if (days !== undefined) return addDays(issueDate, days);
  const date = readTallyDate(raw);
  return date !== "" && date >= issueDate ? date : issueDate;
}

export type LedgerResult = {
  accounts: TallyBatchAccount[];
  /** Ledger names with bill-wise off: their invoices can't be read bill by bill. */
  billWiseOff: string[];
  maxAlterId: number;
};

/** Customer ledgers to accounts. */
export function mapLedgers(xml: string, cursor: number): LedgerResult {
  const ledgers = findAll(assertTallyOk(xml), "LEDGER");
  const result: LedgerResult = {
    accounts: [],
    billWiseOff: [],
    maxAlterId: maxAlterId(ledgers, cursor),
  };
  for (const ledger of ledgers) {
    const name = attr(ledger, "NAME") || text(ledger["NAME"]);
    const guid = text(ledger["GUID"]);
    if (name === "" || guid === "") continue;
    const email = text(ledger["EMAIL"]).split(/[;,\s]+/)[0] ?? "";
    const phone = text(ledger["LEDGERMOBILE"]) || text(ledger["LEDGERPHONE"]);
    const termDays = creditDays(ledger["BILLCREDITPERIOD"]);
    result.accounts.push({
      source_ref: guid,
      name,
      ...(termDays === undefined ? {} : { term_days: termDays }),
      ...(email === "" ? {} : { email }),
      ...(phone === "" ? {} : { phone }),
    });
    if (text(ledger["ISBILLWISEON"]) !== "" && !yes(ledger["ISBILLWISEON"])) {
      result.billWiseOff.push(name);
    }
  }
  return result;
}

export type VoucherKind = "sales" | "receipt" | "credit_note";

/**
 * Which kind of voucher this is. Prefers the flags our request computes from
 * the voucher type's parent (so "Sales GST" counts as sales); falls back to
 * the type's name.
 */
export function voucherKind(voucher: XmlNode): VoucherKind | null {
  if (yes(voucher["SSISSALES"])) return "sales";
  if (yes(voucher["SSISRECEIPT"])) return "receipt";
  if (yes(voucher["SSISCREDITNOTE"])) return "credit_note";
  const name = (text(voucher["VOUCHERTYPENAME"]) || attr(voucher, "VCHTYPE")).toLowerCase();
  if (name.includes("credit note")) return "credit_note";
  if (name.includes("receipt")) return "receipt";
  if (name.includes("sales")) return "sales";
  return null;
}

/** The party's entry in a voucher: the ledger entry naming the party ledger. */
function partyEntry(voucher: XmlNode, party: string): XmlNode | undefined {
  const entries = [
    ...list(voucher["ALLLEDGERENTRIES.LIST"]),
    ...list(voucher["LEDGERENTRIES.LIST"]),
  ];
  return (
    entries.find((entry) => text(entry["LEDGERNAME"]) === party) ??
    entries.find((entry) => yes(entry["ISPARTYLEDGER"]))
  );
}

export type VoucherResult = {
  invoices: TallyBatchInvoice[];
  payments: TallyBatchPayment[];
  /** GUIDs of cancelled vouchers, and of optional (memo) ones. */
  voided: string[];
  /**
   * GUIDs of vouchers read in full: `invoices` and `payments` hold every bill
   * they now carry, so any other bill we stored for them is gone in Tally.
   */
  projected: string[];
  skipped: TallySkip[];
  maxAlterId: number;
};

/** Sales, receipts and credit notes to invoices, payments and voids. */
export function mapVouchers(xml: string, cursor: number): VoucherResult {
  const vouchers = findAll(assertTallyOk(xml), "VOUCHER");
  const result: VoucherResult = {
    invoices: [],
    payments: [],
    voided: [],
    projected: [],
    skipped: [],
    maxAlterId: maxAlterId(vouchers, cursor),
  };

  for (const voucher of vouchers) {
    const guid = text(voucher["GUID"]) || attr(voucher, "REMOTEID");
    const number = text(voucher["VOUCHERNUMBER"]);
    const label = number || guid;
    if (guid === "") continue;
    if (yes(voucher["ISCANCELLED"])) {
      result.voided.push(guid);
      continue;
    }
    // An optional (memo) voucher isn't in the books. One we never imported is
    // a no-op in `tally_apply_batch`; one we did is removed, like a cancel.
    if (yes(voucher["ISOPTIONAL"])) {
      result.voided.push(guid);
      continue;
    }

    const kind = voucherKind(voucher);
    const date = tallyDate(voucher["DATE"]);
    const party = text(voucher["PARTYLEDGERNAME"]);
    if (kind === null || date === "" || party === "") {
      result.skipped.push({
        kind: "invoice",
        ref: label,
        reason: "Not a sales, receipt or credit note voucher we can read.",
      });
      continue;
    }
    const entry = partyEntry(voucher, party);
    if (!entry) {
      result.skipped.push({
        kind: "invoice",
        ref: label,
        reason: `No entry for party "${party}".`,
      });
      continue;
    }
    if (isForeignAmount(entry["AMOUNT"])) {
      result.skipped.push({ kind: "invoice", ref: label, reason: "Not in rupees." });
      continue;
    }
    const narration = text(voucher["NARRATION"]);
    const bills = list(entry["BILLALLOCATIONS.LIST"]);
    // Read whole from here on: its bills below are all it carries now. A sales
    // voucher with no bills joins only once its one invoice is read.
    if (kind !== "sales" || bills.length > 0) result.projected.push(guid);

    if (kind === "sales") {
      if (bills.length === 0) {
        const signed = tallyAmount(entry["AMOUNT"]);
        if (signed === null || !isDebit(signed) || number === "") {
          result.skipped.push({
            kind: "invoice",
            ref: label,
            reason: "No bill and no readable amount.",
          });
          continue;
        }
        result.projected.push(guid);
        result.invoices.push({
          source_ref: `${guid}#${number}`,
          party_name: party,
          invoice_number: number,
          amount: absoluteMoney(signed),
          issue_date: date,
          due_date: date,
        });
        continue;
      }
      for (const bill of bills) {
        const type = text(bill["BILLTYPE"]).toLowerCase();
        const name = text(bill["NAME"]);
        const signed = tallyAmount(bill["AMOUNT"]);
        if (type !== "new ref" || name === "" || signed === null || !isDebit(signed)) continue;
        result.invoices.push({
          source_ref: `${guid}#${name}`,
          party_name: party,
          invoice_number: name,
          amount: absoluteMoney(signed),
          issue_date: date,
          due_date: billDueDate(date, bill["BILLCREDITPERIOD"]),
        });
      }
      continue;
    }

    const marker = readWriteMarker(narration);
    const method = kind === "receipt" ? "Receipt" : "Credit note";
    let settled = 0;
    for (const bill of bills) {
      const type = text(bill["BILLTYPE"]).toLowerCase();
      const name = text(bill["NAME"]);
      const signed = tallyAmount(bill["AMOUNT"]);
      if (type !== "agst ref" || name === "" || signed === null || isDebit(signed)) continue;
      settled += 1;
      result.payments.push({
        source_ref: `${guid}#${name}`,
        party_name: party,
        invoice_number: name,
        amount: absoluteMoney(signed),
        paid_on: date,
        reference: [number, narration].filter(Boolean).join(" · ").slice(0, 500),
        method,
        ...(marker === null ? {} : { write_marker: marker }),
      });
    }
    if (settled === 0) {
      result.skipped.push({
        kind: "payment",
        ref: label,
        reason: "Settles no bill (an advance or On Account amount).",
      });
    }
  }
  return result;
}

/** GUIDs present in Tally, for the weekly reconcile. */
export function parseVoucherGuids(xml: string): Set<string> {
  const doc = assertTallyOk(xml);
  // An empty set voids every invoice we hold, so it has to come from a real
  // collection reply, not an error page or some other document that parsed.
  if (!hasElement(doc, "COLLECTION")) {
    throw new TallyXmlError("Tally's reply wasn't the voucher list we asked for.");
  }
  return new Set(
    findAll(doc, "VOUCHER")
      .map((voucher) => text(voucher["GUID"]) || attr(voucher, "REMOTEID"))
      .filter(Boolean),
  );
}

/**
 * Invoices we hold from Tally whose voucher is no longer in Tally. `known` is
 * our `source_ref`s for the reconciled date range.
 */
export function findDeletedVouchers(known: Iterable<string>, present: Set<string>): string[] {
  const missing = new Set<string>();
  for (const ref of known) {
    if (ref.startsWith("bill:")) continue;
    const guid = ref.split("#")[0]!;
    if (!present.has(guid)) missing.add(guid);
  }
  return [...missing];
}

/**
 * The Bills Receivable report to invoices, keeping only bills dated before
 * `before` (newer bills come from vouchers, with GUIDs). A bill in this report
 * is a run of siblings: BILLFIXED (date, reference, party), BILLCL (signed
 * closing balance), BILLDUE, BILLOVERDUE.
 */
export function mapOutstandingBills(xml: string, before: string): TallyBatchInvoice[] {
  assertTallyOk(xml);
  const nodes = parseTallyXmlOrdered(xml);
  const siblings = flattenToBillRuns(nodes);
  const invoices: TallyBatchInvoice[] = [];
  let current: {
    date: string;
    ref: string;
    party: string;
    balance: string | null;
    due: string;
  } | null = null;
  const flush = () => {
    if (!current) return;
    const { date, ref, party, balance, due } = current;
    if (
      date !== "" &&
      date < before &&
      ref !== "" &&
      party !== "" &&
      balance !== null &&
      isDebit(balance)
    ) {
      invoices.push({
        source_ref: `bill:${party}#${ref}`,
        party_name: party,
        invoice_number: ref,
        amount: absoluteMoney(balance),
        issue_date: date,
        due_date: due !== "" && due >= date ? due : date,
      });
    }
    current = null;
  };
  for (const node of siblings) {
    if (node.tag === "BILLFIXED") {
      flush();
      const field = (tag: string) => node.children.find((child) => child.tag === tag)?.text ?? "";
      current = {
        date: readTallyDate(field("BILLDATE")),
        ref: field("BILLREF"),
        party: field("BILLPARTY"),
        balance: null,
        due: "",
      };
    } else if (current && node.tag === "BILLCL") {
      current.balance = tallyAmount(node.text);
    } else if (current && node.tag === "BILLDUE") {
      current.due = readTallyDate(node.text);
    }
  }
  flush();
  return invoices;
}

/** The element run that holds BILLFIXED siblings, wherever the envelope nests it. */
function flattenToBillRuns(nodes: ReturnType<typeof parseTallyXmlOrdered>) {
  const queue = [...nodes];
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (node.children.some((child) => child.tag === "BILLFIXED")) return node.children;
    queue.push(...node.children);
  }
  return nodes.some((node) => node.tag === "BILLFIXED") ? nodes : [];
}

export type ImportResult = {
  created: number;
  altered: number;
  errors: number;
  lastVoucherId: string;
  lineErrors: string[];
};

/** Tally's reply to a voucher import. */
export function parseImportResult(xml: string): ImportResult {
  const doc = parseTallyXml(xml);
  const response = findAll(doc, "RESPONSE")[0] ?? findAll(doc, "IMPORTRESULT")[0] ?? doc;
  const count = (tag: string) => Number(text(response[tag])) || 0;
  return {
    created: count("CREATED"),
    altered: count("ALTERED"),
    errors: count("ERRORS"),
    lastVoucherId: text(response["LASTVCHID"]),
    lineErrors: findAll(doc, "LINEERROR").map(text).filter(Boolean),
  };
}

/** The GUID of the voucher carrying our marker, or null if Tally has none. */
export function parseMarkerSearch(xml: string, marker: string): string | null {
  // The exact tag anywhere in the narration: a payment reference copied into
  // the narration can carry another `[SS:…]` tag ahead of ours.
  const tag = writeMarkerTag(marker).toLowerCase();
  const match = findAll(assertTallyOk(xml), "VOUCHER").find((voucher) =>
    text(voucher["NARRATION"]).toLowerCase().includes(tag),
  );
  return match ? text(match["GUID"]) || attr(match, "REMOTEID") || null : null;
}
