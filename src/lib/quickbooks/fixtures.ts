/**
 * QuickBooks Online replies for tests, shaped like the examples in Intuit's
 * accounting API reference (developer.intuit.com, minor version 75).
 * Hand-made: replace with captured replies from a sandbox company before
 * relying on the details.
 */

/** Wraps rows the way the query endpoint does. */
export function queryReply(entity: string, rows: unknown[]) {
  return {
    QueryResponse:
      rows.length === 0 ? {} : { [entity]: rows, startPosition: 1, maxResults: rows.length },
    time: "2026-12-05T02:10:00.000-08:00",
  };
}

export const COMPANY_INFO = {
  CompanyInfo: {
    Id: "1",
    CompanyName: "Harbor Freight Co",
    LegalName: "Harbor Freight Company LLC",
    Country: "US",
  },
};

export const PREFERENCES = {
  Preferences: {
    CurrencyPrefs: {
      MultiCurrencyEnabled: false,
      HomeCurrency: { value: "USD" },
    },
  },
};

export const TERMS = [
  { Id: "3", Name: "Net 30", DueDays: 30, Active: true, Type: "STANDARD" },
  { Id: "4", Name: "Net 45", DueDays: 45, Active: true, Type: "STANDARD" },
  { Id: "1", Name: "Due on receipt", DueDays: 0, Active: true, Type: "STANDARD" },
];

export const CUSTOMERS = [
  {
    Id: "58",
    DisplayName: "Bluepeak Media LLC",
    FullyQualifiedName: "Bluepeak Media LLC",
    CompanyName: "Bluepeak Media LLC",
    GivenName: "Ritu",
    FamilyName: "Shah",
    PrimaryEmailAddr: { Address: "ap@bluepeak.example" },
    PrimaryPhone: { FreeFormNumber: "(415) 555-0101" },
    SalesTermRef: { value: "4" },
    Job: false,
    Active: true,
    MetaData: {
      CreateTime: "2026-01-10T09:00:00-08:00",
      LastUpdatedTime: "2026-12-01T11:00:00-08:00",
    },
  },
  {
    Id: "61",
    DisplayName: "Spring launch",
    FullyQualifiedName: "Bluepeak Media LLC:Spring launch",
    Job: true,
    ParentRef: { value: "58" },
    Active: true,
    Mobile: { FreeFormNumber: "(415) 555-0177" },
    MetaData: {
      CreateTime: "2026-02-01T09:00:00-08:00",
      LastUpdatedTime: "2026-12-02T08:30:00-08:00",
    },
  },
  {
    Id: "62",
    DisplayName: "Old Client (deleted)",
    Active: false,
    MetaData: {
      CreateTime: "2025-01-01T09:00:00-08:00",
      LastUpdatedTime: "2026-11-01T09:00:00-08:00",
    },
  },
];

export const INVOICES = [
  {
    Id: "130",
    DocNumber: "1037",
    TxnDate: "2026-10-01",
    DueDate: "2026-11-15",
    TotalAmt: 590.0,
    Balance: 390.0,
    CurrencyRef: { value: "USD", name: "United States Dollar" },
    CustomerRef: { value: "58", name: "Bluepeak Media LLC" },
    BillEmail: { Address: "ap@bluepeak.example" },
    MetaData: {
      CreateTime: "2026-10-01T10:00:00-07:00",
      LastUpdatedTime: "2026-12-03T10:00:00-08:00",
    },
  },
  {
    // Voided in QuickBooks: amounts zeroed, a note added.
    Id: "132",
    DocNumber: "1039",
    TxnDate: "2026-11-10",
    DueDate: "2026-11-25",
    TotalAmt: 0,
    Balance: 0,
    PrivateNote: "Voided",
    CustomerRef: { value: "61", name: "Bluepeak Media LLC:Spring launch" },
    MetaData: { LastUpdatedTime: "2026-12-04T09:00:00-08:00" },
  },
  {
    // No invoice number: custom numbering is off in this company.
    Id: "133",
    TxnDate: "2026-11-12",
    TotalAmt: "1180.50",
    Balance: "1180.50",
    CurrencyRef: { value: "usd" },
    CustomerRef: { value: "58", name: "Bluepeak Media LLC" },
  },
  { Id: "134", TxnDate: "not a date", TotalAmt: 10, Balance: 0, CustomerRef: { value: "58" } },
  { TxnDate: "2026-11-12", TotalAmt: 10, Balance: 0, CustomerRef: { value: "58" } },
];

export const PAYMENTS = [
  {
    Id: "170",
    TxnDate: "2026-11-20",
    TotalAmt: 150,
    CustomerRef: { value: "58" },
    Line: [{ Amount: 150, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] }],
    MetaData: { LastUpdatedTime: "2026-11-20T12:00:00-08:00" },
  },
  {
    Id: "171",
    TxnDate: "2026-12-03",
    TotalAmt: 80,
    CustomerRef: { value: "58" },
    Line: [
      { Amount: 50, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] },
      { Amount: 30, LinkedTxn: [{ TxnId: "90", TxnType: "CreditMemo" }] },
    ],
    MetaData: { LastUpdatedTime: "2026-12-03T12:00:00-08:00" },
  },
];

export const ACCOUNTS = [
  {
    Id: "35",
    Name: "Checking",
    AccountType: "Bank",
    AccountSubType: "Checking",
    CurrencyRef: { value: "USD" },
    Active: true,
  },
  {
    Id: "4",
    Name: "Undeposited Funds",
    AccountType: "Other Current Asset",
    AccountSubType: "UndepositedFunds",
    CurrencyRef: { value: "USD" },
    Active: true,
  },
  {
    Id: "36",
    Name: "Euro account",
    AccountType: "Bank",
    CurrencyRef: { value: "EUR" },
    Active: true,
  },
  { Id: "37", Name: "Old savings", AccountType: "Bank", Active: false },
  { Id: "38", Name: "Prepaid expenses", AccountType: "Other Current Asset", Active: true },
];

export const PAYMENT_METHODS = [
  { Id: "1", Name: "Cash", Active: true },
  { Id: "2", Name: "Check", Active: true },
  { Id: "9", Name: "Barter", Active: false },
];

export const PAYMENT_CREATED = {
  Payment: {
    Id: "177",
    TxnDate: "2026-12-04",
    TotalAmt: 400,
    PaymentRefNum: "SS-ABCDEF123456",
    CustomerRef: { value: "59" },
  },
  time: "2026-12-05T02:10:00.000-08:00",
};

export const VALIDATION_FAULT = {
  Fault: {
    Error: [
      {
        Message: "A business validation error has occurred while processing your request",
        Detail: "Business Validation Error: The amount applied exceeds the open balance.",
        code: "6000",
        element: "",
      },
    ],
    type: "ValidationFault",
  },
  time: "2026-12-05T02:10:00.000-08:00",
};
