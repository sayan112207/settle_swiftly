import { describe, expect, test } from "bun:test";

import { tallyBatchSchema } from "@/lib/tally/batch";
import {
  BILLS_RECEIVABLE_XML,
  COMPANIES_XML,
  IMPORT_ERROR_XML,
  IMPORT_OK_XML,
  LEDGERS_XML,
  MARKER_SEARCH_XML,
  STATUS_ERROR_XML,
  VOUCHER_GUIDS_XML,
  VOUCHERS_XML,
} from "@/lib/tally/fixtures";
import {
  addDays,
  billDueDate,
  creditDays,
  findDeletedVouchers,
  mapLedgers,
  mapOutstandingBills,
  mapVouchers,
  parseCompanies,
  parseImportResult,
  parseMarkerSearch,
  parseVoucherGuids,
} from "@/lib/tally/map";
import {
  ledgersRequest,
  readWriteMarker,
  receiptVoucherRequest,
  vouchersRequest,
  writeMarkerTag,
} from "@/lib/tally/requests";
import {
  financialYearEnd,
  indianFinancialYearStart,
  monthWindows,
  pullTally,
  reconcileTally,
} from "@/lib/tally/sync";
import { absoluteMoney, escapeXml, isDebit, sanitizeTallyXml, tallyAmount } from "@/lib/tally/xml";

const MARKER = "3f0b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("xml helpers", () => {
  test("escapes what we send", () => {
    expect(escapeXml(`Patel & Sons <"A">`)).toBe("Patel &amp; Sons &lt;&quot;A&quot;&gt;");
  });

  test("strips control characters Tally emits", () => {
    expect(sanitizeTallyXml("<A>x&#4;y\u0004</A>")).toBe("<A>xy</A>");
    expect(sanitizeTallyXml("<A>&#8377;</A>")).toBe("<A>&#8377;</A>");
  });

  test("amounts stay strings, debit is negative, foreign amounts take the rupee value", () => {
    expect(tallyAmount("-1,18,000.00")).toBe("-118000.00");
    expect(tallyAmount("-$100.00 @ ₹ 83.00/$ = -₹ 8300.00")).toBe("-8300.00");
    expect(tallyAmount("")).toBeNull();
    expect(isDebit("-0.00")).toBe(false);
    expect(isDebit("-5")).toBe(true);
    expect(absoluteMoney("-118000")).toBe("118000.00");
    expect(absoluteMoney("12.5")).toBe("12.50");
    expect(absoluteMoney("007.129")).toBe("7.12");
  });
});

describe("requests", () => {
  test("ledgers: debtors and sub-groups, changed since the cursor, company escaped", () => {
    const xml = ledgersRequest("A & B Traders", 118);
    expect(xml.includes("<SVCURRENTCOMPANY>A &amp; B Traders</SVCURRENTCOMPANY>")).toBe(true);
    expect(xml.includes("<CHILDOF>Sundry Debtors</CHILDOF><BELONGSTO>Yes</BELONGSTO>")).toBe(true);
    expect(xml.includes("$AlterID &gt; 118")).toBe(true);
  });

  test("vouchers: date range in Tally's format", () => {
    const xml = vouchersRequest("Co", { from: "2026-04-01", to: "2026-04-30" }, 0);
    expect(xml.includes(`<SVFROMDATE TYPE="Date">20260401</SVFROMDATE>`)).toBe(true);
    expect(xml.includes(`<SVTODATE TYPE="Date">20260430</SVTODATE>`)).toBe(true);
  });

  test("receipt: party credited against the bill, bank debited, marker in narration, create only", () => {
    const xml = receiptVoucherRequest("Co", {
      marker: MARKER,
      date: "2026-11-25",
      partyLedger: "Patel & Sons",
      depositLedger: "HDFC Bank",
      billReference: "INV-2088",
      amount: "50000.00",
      narration: "Received via Settle Swiftly",
    });
    expect(xml.includes(`ACTION="Create"`)).toBe(true);
    expect(xml.includes("Alter")).toBe(false);
    expect(xml.includes("<BILLTYPE>Agst Ref</BILLTYPE>")).toBe(true);
    expect(xml.includes("<AMOUNT>-50000.00</AMOUNT>")).toBe(true);
    expect(xml.includes(writeMarkerTag(MARKER))).toBe(true);
    expect(xml.includes("Patel &amp; Sons")).toBe(true);
  });

  test("marker round-trip", () => {
    expect(readWriteMarker(`paid ${writeMarkerTag(MARKER.toUpperCase())}`)).toBe(MARKER);
    expect(readWriteMarker("paid [SS:not-a-uuid]")).toBeNull();
  });

  test("a copied marker in the text can't stand in for ours", () => {
    const other = "00000000-0000-4000-8000-000000000000";
    // Ours is appended last, so it is the one read back.
    expect(readWriteMarker(`ref ${writeMarkerTag(other)} ${writeMarkerTag(MARKER)}`)).toBe(MARKER);
    // And a marker in the payment's own text is dropped before we add ours.
    const xml = receiptVoucherRequest("Meridian Traders Co", {
      marker: MARKER,
      date: "2026-11-25",
      partyLedger: "Patel & Sons",
      depositLedger: "HDFC Bank",
      billReference: "INV-2088",
      amount: "50000.00",
      narration: `Settle Swiftly ${writeMarkerTag(other)}`,
    });
    expect(xml.includes(other)).toBe(false);
    expect(xml.includes(writeMarkerTag(MARKER))).toBe(true);
  });
});

describe("mapping replies", () => {
  test("companies", () => {
    expect(parseCompanies(COMPANIES_XML)).toEqual([
      {
        name: "Meridian Traders Co",
        guid: "1f2e3d4c-0000-4000-8000-00000000c0de",
        startingFrom: "2026-04-01",
      },
    ]);
  });

  test("ledgers become accounts with terms, first email and phone; bill-wise off is flagged", () => {
    const result = mapLedgers(LEDGERS_XML, 0);
    expect(result.accounts).toHaveLength(3);
    expect(result.accounts[0]).toEqual({
      source_ref: "aaaa0001-0000-4000-8000-000000000001-00000012",
      name: "Patel & Sons",
      term_days: 30,
      email: "ap@patel.example",
      phone: "+91 98450 11223",
    });
    expect(result.maxAlterId).toBe(121);
    expect(result.billWiseOff).toEqual(["Cash Customer"]);
  });

  test("vouchers: bills become invoices with due dates from the credit period", () => {
    const result = mapVouchers(VOUCHERS_XML, 0);
    const byNumber = new Map(result.invoices.map((invoice) => [invoice.invoice_number, invoice]));
    expect(byNumber.get("INV-2088")).toEqual({
      source_ref: "bbbb0001-0000-4000-8000-000000002088#INV-2088",
      party_name: "Patel & Sons",
      invoice_number: "INV-2088",
      amount: "118000.00",
      issue_date: "2026-09-03",
      due_date: "2026-10-03",
    });
    expect(byNumber.get("INV-2117")?.due_date).toBe("2026-11-12");
    // Bill-wise off: one invoice per voucher, due on its date.
    expect(byNumber.get("C-45")?.due_date).toBe("2026-11-05");
    expect(result.maxAlterId).toBe(922);
  });

  test("vouchers: receipts settle bills, advances and On Account are skipped, marker kept", () => {
    const result = mapVouchers(VOUCHERS_XML, 0);
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0]).toEqual({
      source_ref: "bbbb0001-0000-4000-8000-00000000c501#INV-2117",
      party_name: "Northline Creative",
      invoice_number: "INV-2117",
      amount: "20000.00",
      paid_on: "2026-11-20",
      reference: `R-41 · UTR 4417 ${writeMarkerTag(MARKER)}`,
      method: "Receipt",
      write_marker: MARKER,
    });
    expect(result.skipped.some((skip) => skip.ref === "R-42")).toBe(true);
  });

  test("vouchers: cancelled ones are voided, foreign-currency ones skipped", () => {
    const result = mapVouchers(VOUCHERS_XML, 0);
    expect(result.voided).toEqual(["bbbb0001-0000-4000-8000-000000002099"]);
    expect(result.invoices.some((invoice) => invoice.invoice_number === "EXP-1")).toBe(false);
    expect(result.skipped.find((skip) => skip.ref === "EXP-1")?.reason).toBe("Not in rupees.");
    // Read whole, so bills taken off them later are noticed; cancelled ones aren't.
    expect(result.projected.length > 0).toBe(true);
    expect(result.projected.includes("bbbb0001-0000-4000-8000-000000002099")).toBe(false);
  });

  test("vouchers: an optional voucher is voided like a cancelled one", () => {
    const optional = VOUCHERS_XML.replace(
      /<ISCANCELLED>No<\/ISCANCELLED><ISOPTIONAL>No<\/ISOPTIONAL>/,
      "<ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>Yes</ISOPTIONAL>",
    );
    const before = mapVouchers(VOUCHERS_XML, 0);
    const after = mapVouchers(optional, 0);
    expect(after.voided.length).toBe(before.voided.length + 1);
  });

  test("every mapped row satisfies the batch contract", () => {
    const vouchers = mapVouchers(VOUCHERS_XML, 0);
    const parsed = tallyBatchSchema.safeParse({
      accounts: mapLedgers(LEDGERS_XML, 0).accounts,
      invoices: vouchers.invoices,
      payments: vouchers.payments,
      voided: vouchers.voided,
      projected: vouchers.projected,
      cursors: { ledger: 121, voucher: 922 },
    });
    expect(parsed.success).toBe(true);
  });

  test("Bills Receivable: open debit bills before the cut-off, advances skipped", () => {
    const invoices = mapOutstandingBills(BILLS_RECEIVABLE_XML, "2026-04-01");
    expect(invoices).toEqual([
      {
        source_ref: "bill:Kaveri & Sons#INV-1950",
        party_name: "Kaveri & Sons",
        invoice_number: "INV-1950",
        amount: "180000.00",
        issue_date: "2026-02-12",
        due_date: "2026-03-14",
      },
    ]);
  });

  test("errors: a STATUS 0 reply throws with Tally's message", () => {
    expect(() => parseCompanies(STATUS_ERROR_XML)).toThrow("SVCurrentCompany");
    expect(() => parseCompanies("Unknown Request, cannot be processed")).toThrow("Unknown Request");
  });

  test("import replies", () => {
    expect(parseImportResult(IMPORT_OK_XML)).toEqual({
      created: 1,
      altered: 0,
      errors: 0,
      lastVoucherId: "4417",
      lineErrors: [],
    });
    expect(parseImportResult(IMPORT_ERROR_XML).lineErrors).toEqual(["Voucher date is missing."]);
  });

  test("finding our voucher by marker", () => {
    expect(parseMarkerSearch(MARKER_SEARCH_XML, MARKER)).toBe(
      "bbbb0001-0000-4000-8000-00000000c501",
    );
    expect(parseMarkerSearch(MARKER_SEARCH_XML, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  test("reconcile refuses a reply that isn't a voucher list", () => {
    const notAList = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DATA></DATA></BODY></ENVELOPE>`;
    expect(() => parseVoucherGuids(notAList)).toThrow();
  });

  test("XML that isn't well formed is refused", () => {
    expect(() => mapVouchers("<ENVELOPE><BODY><DATA>", 0)).toThrow();
  });

  test("reconcile: GUIDs we hold that Tally no longer has", () => {
    const present = parseVoucherGuids(VOUCHER_GUIDS_XML);
    expect(
      findDeletedVouchers(
        [
          "bbbb0001-0000-4000-8000-000000002088#INV-2088",
          "bbbb0001-0000-4000-8000-000000002117#INV-2117",
          "bill:Kaveri & Sons#INV-1950",
        ],
        present,
      ),
    ).toEqual(["bbbb0001-0000-4000-8000-000000002117"]);
  });
});

describe("dates and terms", () => {
  test("credit periods and due dates", () => {
    expect(creditDays("30 Days")).toBe(30);
    expect(creditDays("0 Days")).toBe(undefined);
    expect(creditDays("12-Nov-2026")).toBe(undefined);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(billDueDate("2026-09-03", "30 Days")).toBe("2026-10-03");
    expect(billDueDate("2026-09-03", "1-Sep-2026")).toBe("2026-09-03");
    expect(billDueDate("2026-09-03", "")).toBe("2026-09-03");
  });

  test("financial year and month windows", () => {
    expect(indianFinancialYearStart("2026-12-04")).toBe("2026-04-01");
    expect(indianFinancialYearStart("2027-02-10")).toBe("2026-04-01");
    expect(financialYearEnd("2026-04-01")).toBe("2027-03-31");
    const windows = monthWindows("2026-04-01", "2027-03-31");
    expect(windows).toHaveLength(12);
    expect(windows[1]).toEqual({ from: "2026-05-01", to: "2026-05-31" });
    expect(windows.at(-1)).toEqual({ from: "2027-03-01", to: "2027-03-31" });
  });
});

describe("sync pass", () => {
  /** A fake Tally: answers by which request it was sent, and logs them. */
  function fakeTally() {
    const sent: string[] = [];
    const transport = async (xml: string) => {
      sent.push(xml);
      if (xml.includes("<ID>SSDebtors</ID>")) return LEDGERS_XML;
      if (xml.includes("Bills Receivable")) return BILLS_RECEIVABLE_XML;
      if (xml.includes("<ID>SSVoucherGuids</ID>")) return VOUCHER_GUIDS_XML;
      if (xml.includes("<ID>SSVouchers</ID>")) {
        return xml.includes('<SVFROMDATE TYPE="Date">20260901</SVFROMDATE>') ||
          xml.includes(
            '<SVFROMDATE TYPE="Date">20260401</SVFROMDATE><SVTODATE TYPE="Date">20270331',
          )
          ? VOUCHERS_XML
          : COMPANIES_XML.replace(/<COMPANY[\s\S]*<\/COMPANY>/, "");
      }
      throw new Error("unexpected request");
    };
    return { sent, transport };
  }

  test("first sync: ledgers first, older open bills, then a month at a time; cursor on the last batch", async () => {
    const { sent, transport } = fakeTally();
    const pass = await pullTally(transport, {
      company: "Meridian Traders Co",
      cursors: { ledger: 0, voucher: 0 },
      today: "2026-12-04",
    });
    expect(pass.kind).toBe("full");
    expect(sent).toHaveLength(1 + 1 + 12);
    expect(pass.batches[0]?.accounts).toHaveLength(3);
    expect(pass.batches[0]?.cursors).toEqual({ ledger: 121 });
    expect(pass.batches[1]?.invoices[0]?.invoice_number).toBe("INV-1950");
    expect(pass.batches.at(-1)?.cursors.voucher).toBe(922);
    expect(pass.batches.slice(0, -1).every((batch) => batch.cursors.voucher === undefined)).toBe(
      true,
    );
    expect(pass.billWiseOff).toEqual(["Cash Customer"]);
  });

  test("incremental: one ledger and one voucher request, no report", async () => {
    const { sent, transport } = fakeTally();
    const pass = await pullTally(transport, {
      company: "Meridian Traders Co",
      cursors: { ledger: 121, voucher: 900 },
      today: "2026-12-04",
    });
    expect(pass.kind).toBe("incremental");
    expect(sent).toHaveLength(2);
    expect(sent[1]?.includes("$AlterID &gt; 900")).toBe(true);
  });

  test("reconcile voids what Tally no longer has", async () => {
    const { transport } = fakeTally();
    const batch = await reconcileTally(transport, {
      company: "Meridian Traders Co",
      today: "2026-12-04",
      known: ["bbbb0001-0000-4000-8000-000000002117#INV-2117"],
    });
    expect(batch.voided).toEqual(["bbbb0001-0000-4000-8000-000000002117"]);
  });
});
