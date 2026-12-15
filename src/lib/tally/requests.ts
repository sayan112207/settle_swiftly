/**
 * The XML requests we send to TallyPrime's HTTP server (via the connector).
 *
 * Reads use Tally's collection export with an inline TDL collection, so we
 * fetch exactly the fields we map and nothing else from the books. Writes use
 * Tally's voucher import.
 *
 * UNVERIFIED: written from Tally's published XML formats, not yet run against
 * a live TallyPrime. Check each builder in TallyPrime API Explorer (docs:
 * tallysolutions.com/tallyprime-api-explorer) before relying on it, starting
 * with the TDL in `ledgersRequest` and `vouchersRequest`.
 */

import { escapeXml, toTallyDate } from "@/lib/tally/xml";

/** The parent group whose ledgers are customers. Sub-groups are included. */
export const DEBTORS_GROUP = "Sundry Debtors";

/** Marks a voucher we created, inside its narration: `[SS:<uuid>]`. */
export function writeMarkerTag(marker: string): string {
  return `[SS:${marker}]`;
}

/**
 * Reads our marker back out of a narration, or null. The last tag wins: ours
 * is appended after the payment's own text, which may contain another tag.
 */
export function readWriteMarker(narration: string): string | null {
  const matches = [
    ...narration.matchAll(
      /\[SS:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi,
    ),
  ];
  const last = matches.at(-1);
  return last ? last[1]!.toLowerCase() : null;
}

/** Removes anything shaped like our marker, so copied text can't carry one. */
export function stripWriteMarkers(value: string): string {
  return value
    .replace(/\[SS:[^\]]*\]/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Static variables common to every request: XML out, and which company. */
function staticVariables(company: string | null, extra = ""): string {
  const companyTag =
    company === null ? "" : `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>`;
  return `<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${companyTag}${extra}</STATICVARIABLES>`;
}

/** A collection export wrapping one inline TDL collection definition. */
function collectionRequest(
  id: string,
  company: string | null,
  collectionBody: string,
  formulas: Record<string, string> = {},
  extraStatics = "",
): string {
  const systems = Object.entries(formulas)
    .map(
      ([name, formula]) =>
        `<SYSTEM TYPE="Formulae" NAME="${escapeXml(name)}">${escapeXml(formula)}</SYSTEM>`,
    )
    .join("");
  return [
    "<ENVELOPE>",
    `<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER>`,
    "<BODY><DESC>",
    staticVariables(company, extraStatics),
    `<TDL><TDLMESSAGE><COLLECTION NAME="${id}" ISMODIFY="No">${collectionBody}</COLLECTION>${systems}</TDLMESSAGE></TDL>`,
    "</DESC></BODY>",
    "</ENVELOPE>",
  ].join("");
}

/** The companies currently loaded in Tally, with their GUIDs. */
export function companiesRequest(): string {
  return collectionRequest(
    "SSCompanies",
    null,
    "<TYPE>Company</TYPE><FETCH>NAME, GUID, STARTINGFROM, BOOKSFROM</FETCH>",
  );
}

/**
 * Customer ledgers (under Sundry Debtors, sub-groups included) altered since
 * `sinceAlterId`. Pass 0 for every ledger.
 */
export function ledgersRequest(company: string, sinceAlterId: number): string {
  return collectionRequest(
    "SSDebtors",
    company,
    [
      "<TYPE>Ledger</TYPE>",
      `<CHILDOF>${escapeXml(DEBTORS_GROUP)}</CHILDOF><BELONGSTO>Yes</BELONGSTO>`,
      "<FETCH>NAME, GUID, ALTERID, PARENT, EMAIL, LEDGERPHONE, LEDGERMOBILE, PARTYGSTIN, BILLCREDITPERIOD, ISBILLWISEON</FETCH>",
      "<FILTER>SSChangedSince</FILTER>",
    ].join(""),
    { SSChangedSince: `$AlterID > ${Math.max(0, Math.trunc(sinceAlterId))}` },
  );
}

/**
 * Sales, receipt and credit-note vouchers dated `from`..`to` and altered since
 * `sinceAlterId`, with their party entries and bill allocations. Each voucher
 * also carries computed flags (SSISSALES, SSISRECEIPT, SSISCREDITNOTE) so a
 * renamed voucher type, such as "Sales GST", is still classified correctly.
 */
export function vouchersRequest(
  company: string,
  range: { from: string; to: string },
  sinceAlterId: number,
): string {
  return collectionRequest(
    "SSVouchers",
    company,
    [
      "<TYPE>Voucher</TYPE>",
      "<FETCH>GUID, ALTERID, DATE, VOUCHERTYPENAME, VOUCHERNUMBER, PARTYLEDGERNAME, NARRATION, ISCANCELLED, ISOPTIONAL, ALLLEDGERENTRIES.LIST, LEDGERENTRIES.LIST</FETCH>",
      "<COMPUTE>SSISSALES : $$IsSales:$VoucherTypeName</COMPUTE>",
      "<COMPUTE>SSISRECEIPT : $$IsReceipt:$VoucherTypeName</COMPUTE>",
      "<COMPUTE>SSISCREDITNOTE : $$IsCreditNote:$VoucherTypeName</COMPUTE>",
      "<FILTER>SSWantedType, SSChangedSince</FILTER>",
    ].join(""),
    {
      SSWantedType:
        "$$IsSales:$VoucherTypeName OR $$IsReceipt:$VoucherTypeName OR $$IsCreditNote:$VoucherTypeName",
      SSChangedSince: `$AlterID > ${Math.max(0, Math.trunc(sinceAlterId))}`,
    },
    `<SVFROMDATE TYPE="Date">${toTallyDate(range.from)}</SVFROMDATE><SVTODATE TYPE="Date">${toTallyDate(range.to)}</SVTODATE>`,
  );
}

/**
 * Only the GUIDs of the same vouchers, for the weekly reconcile that finds
 * vouchers deleted in Tally.
 */
export function voucherGuidsRequest(company: string, range: { from: string; to: string }): string {
  return collectionRequest(
    "SSVoucherGuids",
    company,
    "<TYPE>Voucher</TYPE><FETCH>GUID</FETCH><FILTER>SSWantedType</FILTER>",
    {
      SSWantedType:
        "$$IsSales:$VoucherTypeName OR $$IsReceipt:$VoucherTypeName OR $$IsCreditNote:$VoucherTypeName",
    },
    `<SVFROMDATE TYPE="Date">${toTallyDate(range.from)}</SVFROMDATE><SVTODATE TYPE="Date">${toTallyDate(range.to)}</SVTODATE>`,
  );
}

/**
 * The Bills Receivable report: every open bill, whatever its date. Used on the
 * first sync for bills older than the vouchers we pull.
 */
export function outstandingBillsRequest(company: string): string {
  return [
    "<ENVELOPE>",
    "<HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER>",
    "<BODY><EXPORTDATA><REQUESTDESC><REPORTNAME>Bills Receivable</REPORTNAME>",
    staticVariables(company),
    "</REQUESTDESC></EXPORTDATA></BODY>",
    "</ENVELOPE>",
  ].join("");
}

/** A receipt to post into Tally, against one bill. */
export type ReceiptVoucher = {
  /** Our `tally_writes.marker`, written into the narration. */
  marker: string;
  date: string;
  partyLedger: string;
  /** The ledger the money went into: a bank or cash ledger in Tally. */
  depositLedger: string;
  billReference: string;
  /** Decimal string, positive, two places. */
  amount: string;
  narration: string;
};

/**
 * Creates one receipt voucher: the customer credited against the bill (`Agst
 * Ref`), the bank or cash ledger debited. Tally signs debits negative.
 * Only ever `ACTION="Create"`; we never alter or delete a voucher.
 */
export function receiptVoucherRequest(company: string, receipt: ReceiptVoucher): string {
  const amount = receipt.amount;
  const narration =
    `${stripWriteMarkers(receipt.narration)} ${writeMarkerTag(receipt.marker)}`.trim();
  return [
    "<ENVELOPE>",
    "<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>",
    "<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>",
    `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>`,
    "</REQUESTDESC><REQUESTDATA><TALLYMESSAGE>",
    '<VOUCHER VCHTYPE="Receipt" ACTION="Create">',
    `<DATE>${toTallyDate(receipt.date)}</DATE>`,
    "<VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>",
    `<NARRATION>${escapeXml(narration)}</NARRATION>`,
    `<PARTYLEDGERNAME>${escapeXml(receipt.partyLedger)}</PARTYLEDGERNAME>`,
    "<ALLLEDGERENTRIES.LIST>",
    `<LEDGERNAME>${escapeXml(receipt.partyLedger)}</LEDGERNAME>`,
    "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>",
    `<AMOUNT>${amount}</AMOUNT>`,
    "<BILLALLOCATIONS.LIST>",
    `<NAME>${escapeXml(receipt.billReference)}</NAME>`,
    "<BILLTYPE>Agst Ref</BILLTYPE>",
    `<AMOUNT>${amount}</AMOUNT>`,
    "</BILLALLOCATIONS.LIST>",
    "</ALLLEDGERENTRIES.LIST>",
    "<ALLLEDGERENTRIES.LIST>",
    `<LEDGERNAME>${escapeXml(receipt.depositLedger)}</LEDGERNAME>`,
    "<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>",
    `<AMOUNT>-${amount}</AMOUNT>`,
    "</ALLLEDGERENTRIES.LIST>",
    "</VOUCHER>",
    "</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY>",
    "</ENVELOPE>",
  ].join("");
}

/**
 * Vouchers whose narration carries our marker, around the date we wrote. Run
 * before retrying a write whose outcome is unknown: if it's there, the write
 * landed.
 */
export function findVoucherByMarkerRequest(
  company: string,
  marker: string,
  range: { from: string; to: string },
): string {
  return collectionRequest(
    "SSMarker",
    company,
    "<TYPE>Voucher</TYPE><FETCH>GUID, NARRATION</FETCH><FILTER>SSHasMarker</FILTER>",
    { SSHasMarker: `$Narration CONTAINS "${writeMarkerTag(marker)}"` },
    `<SVFROMDATE TYPE="Date">${toTallyDate(range.from)}</SVFROMDATE><SVTODATE TYPE="Date">${toTallyDate(range.to)}</SVTODATE>`,
  );
}
