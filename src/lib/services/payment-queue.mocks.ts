import type { Allocation, MoneyEvent, PaymentQueue } from "@/lib/schemas/payment-queue";

/** Sample queue for mock mode. Every client, invoice and UTR is invented. */

const to = (invoice_id: string, amount_paise: number, tds_paise = 0): Allocation => ({
  invoice_id,
  amount_paise,
  tds_paise,
});

const event = (
  id: string,
  account: [string, string] | null,
  amount_paise: number,
  status: MoneyEvent["status"],
  reason: string,
  extra: Partial<MoneyEvent> = {},
): MoneyEvent => ({
  id,
  account_id: account?.[0] ?? null,
  account_name: account?.[1] ?? null,
  amount_paise,
  applied_paise: status === "applied" ? amount_paise : 0,
  received_on: "2026-12-26",
  method: "NEFT",
  utr: `HDFCN52026${id.toUpperCase()}4471`,
  narration: "",
  status,
  reason,
  suggested: [],
  applied: [],
  in_books: false,
  ...extra,
});

const meridian: [string, string] = ["a1", "Meridian Foods"];
const kestrel: [string, string] = ["a2", "Kestrel Studio"];
const northwind: [string, string] = ["a3", "Northwind Logistics"];

export function sampleQueue(): PaymentQueue {
  const invoice = (
    invoice_id: string,
    account_id: string,
    open_paise: number,
    due_date: string,
  ) => ({ invoice_id, account_id, number: invoice_id, open_paise, due_date });
  return {
    accounts: [meridian, kestrel, northwind].map(([account_id, name]) => ({ account_id, name })),
    invoices: [
      invoice("INV-1042", "a1", 46000000, "2026-11-20"),
      invoice("INV-1058", "a1", 9600000, "2026-12-05"),
      invoice("INV-2052", "a2", 21000000, "2026-12-12"),
      invoice("INV-3011", "a3", 7500000, "2026-11-28"),
      invoice("INV-3019", "a3", 7500000, "2026-12-18"),
    ],
    events: [
      event("e1", meridian, 9600000, "confident", "Amount matches INV-1058 exactly.", {
        suggested: [to("INV-1058", 9600000)],
      }),
      event("e2", kestrel, 13500000, "confident", "The narration names INV-2052.", {
        narration: "INV-2052 PART PAYMENT",
        suggested: [to("INV-2052", 13500000)],
      }),
      event("e3", meridian, 45220300, "review", "Looks like INV-1042 less TDS. Check it.", {
        method: "RTGS",
        suggested: [to("INV-1042", 45220300, 779700)],
      }),
      event("e4", northwind, 7500000, "review", "Two invoices are exactly this amount.", {
        suggested: [to("INV-3011", 7500000)],
      }),
      event("e5", null, 5850000, "unmatched", "Paid to your current account, so no client.", {
        narration: "NEFT CR 000482",
      }),
      event("e6", kestrel, 4000000, "applied", "Applied to INV-2048.", {
        received_on: "2026-12-22",
        applied: [to("INV-2048", 4000000)],
        in_books: true,
      }),
      event("e7", northwind, 2500000, "on_account", "Advance, no invoice yet.", {
        received_on: "2026-12-19",
      }),
    ],
  };
}
