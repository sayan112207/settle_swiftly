/**
 * Zoho Books replies for tests, shaped like the examples in Zoho's API docs
 * (www.zoho.com/books/api/v3). Hand-made: replace with captured replies from a
 * real organisation before relying on the details.
 */

export const ORGANIZATIONS = {
  code: 0,
  message: "success",
  organizations: [
    {
      organization_id: "60012345678",
      name: "Lakeview Studio",
      currency_code: "INR",
      is_default_org: true,
    },
    {
      organization_id: "60012345679",
      name: "Lakeview Exports",
      currency_code: "USD",
      is_default_org: false,
    },
  ],
};

export const CONTACTS_PAGE_1 = {
  code: 0,
  message: "success",
  contacts: [
    {
      contact_id: "1001",
      contact_name: "Bluepeak Media LLP",
      company_name: "Bluepeak Media LLP",
      contact_type: "customer",
      first_name: "Ritu",
      last_name: "Shah",
      email: "ap@bluepeak.example",
      phone: "",
      mobile: "+91 98450 11111",
      payment_terms: 45,
      last_modified_time: "2026-12-01T10:15:00+0530",
    },
    {
      contact_id: "2001",
      contact_name: "Paper & Ink Supplies",
      contact_type: "vendor",
      last_modified_time: "2026-12-02T09:00:00+0530",
    },
  ],
  page_context: { page: 1, per_page: 200, has_more_page: true },
};

export const CONTACTS_PAGE_2 = {
  code: 0,
  message: "success",
  contacts: [
    {
      contact_id: "1002",
      contact_name: "Orchid Hotels",
      contact_type: "customer",
      email: "",
      phone: "080 4100 2200",
      payment_terms: 0,
      last_modified_time: "2026-12-03T18:40:00+0530",
    },
  ],
  page_context: { page: 2, per_page: 200, has_more_page: false },
};

/** Unpaid phase of the invoice backfill. */
export const INVOICES_UNPAID = {
  code: 0,
  message: "success",
  invoices: [
    {
      invoice_id: "9001",
      customer_id: "1001",
      customer_name: "Bluepeak Media LLP",
      status: "partially_paid",
      invoice_number: "INV-000112",
      date: "2026-10-01",
      due_date: "2026-11-15",
      currency_code: "INR",
      total: 59000,
      balance: 39000,
      email: "ap@bluepeak.example",
      last_payment_date: "2026-11-20",
      last_modified_time: "2026-11-20T12:00:00+0530",
    },
    {
      invoice_id: "9002",
      customer_id: "1002",
      customer_name: "Orchid Hotels",
      status: "overdue",
      invoice_number: "INV-000118",
      date: "2026-11-02",
      due_date: "2026-12-02",
      currency_code: "INR",
      total: 118000,
      balance: 118000,
      last_payment_date: "",
      last_modified_time: "2026-11-02T09:30:00+0530",
    },
  ],
  page_context: { page: 1, per_page: 200, has_more_page: false },
};

/** Recent phase: paid history, a draft, a void, a foreign-currency invoice, and a broken row. */
export const INVOICES_RECENT = {
  code: 0,
  message: "success",
  invoices: [
    {
      invoice_id: "9003",
      customer_id: "1003",
      customer_name: "Kestrel Labs",
      status: "paid",
      invoice_number: "INV-000121",
      date: "2026-11-10",
      due_date: "2026-11-25",
      currency_code: "usd",
      total: 2400,
      balance: 0,
      last_payment_date: "2026-11-24",
      last_modified_time: "2026-11-24T16:05:00+0530",
    },
    {
      invoice_id: "9004",
      customer_id: "1002",
      customer_name: "Orchid Hotels",
      status: "draft",
      invoice_number: "INV-000122",
      date: "2026-11-12",
      due_date: "2026-12-12",
      currency_code: "INR",
      total: 5000,
      balance: 5000,
      last_modified_time: "2026-11-12T11:00:00+0530",
    },
    {
      invoice_id: "9005",
      customer_id: "1001",
      customer_name: "Bluepeak Media LLP",
      status: "void",
      invoice_number: "INV-000099",
      date: "2026-06-01",
      due_date: "2026-07-01",
      currency_code: "INR",
      total: 40.6,
      balance: 0,
      last_modified_time: "2026-07-03T08:00:00+0530",
    },
    {
      invoice_id: "9006",
      customer_id: "1001",
      status: "sent",
      invoice_number: "BROKEN",
      date: "not a date",
      total: "x",
      balance: 0,
    },
  ],
  page_context: { page: 1, per_page: 200, has_more_page: false },
};

export const PAYMENT_CREATED = {
  code: 0,
  message: "The payment has been created.",
  payment: {
    payment_id: "7700001",
    payment_mode: "banktransfer",
    amount: 40000,
    date: "2026-12-04",
    reference_number: "SS-ABCDEF123456",
    invoices: [{ invoice_id: "9002", amount_applied: 40000, balance_amount: 78000 }],
  },
};

export const PAYMENT_SEARCH_HIT = {
  code: 0,
  message: "success",
  customerpayments: [{ payment_id: "7700001", reference_number: "SS-ABCDEF123456", amount: 40000 }],
  page_context: { page: 1, per_page: 200, has_more_page: false },
};

export const PAYMENT_SEARCH_MISS = {
  code: 0,
  message: "success",
  customerpayments: [],
  page_context: null,
};

/** Zoho refusing a payment larger than the invoice's balance. */
export const PAYMENT_TOO_LARGE = {
  code: 24016,
  message: "The amount entered is more than the balance due for this invoice.",
};

export const DAILY_LIMIT = {
  code: 45,
  message: "The API call for this organization has exceeded the maximum call rate limit of 1000.",
};

export const BANK_ACCOUNTS = {
  code: 0,
  message: "success",
  bankaccounts: [
    {
      account_id: "460000000048001",
      account_name: "HDFC Current",
      account_type: "bank",
      currency_code: "INR",
      is_active: true,
    },
    {
      account_id: "460000000048002",
      account_name: "Petty Cash",
      account_type: "cash",
      currency_code: "INR",
      is_active: true,
    },
    {
      account_id: "460000000048003",
      account_name: "Old SBI",
      account_type: "bank",
      currency_code: "INR",
      is_active: false,
    },
    {
      account_id: "460000000048004",
      account_name: "HDFC Credit Card",
      account_type: "credit_card",
      currency_code: "INR",
      is_active: true,
    },
  ],
};
