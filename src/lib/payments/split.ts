import type { Allocation, OpenInvoice } from "@/lib/schemas/payment-queue";

/** Arithmetic for applying one credit across invoices. All integer paise. */

/** "4,52,203.50" → 45220350. Empty is zero; anything else unreadable is null. */
export function toPaise(input: string): number | null {
  const text = input.replace(/[,\s₹]/g, "");
  if (text === "") return 0;
  const match = /^(\d{1,11})(?:\.(\d{0,2}))?$/.exec(text);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** 45220350 → "452203.50", the shape `formatINR` reads. */
export function fromPaise(paise: number): string {
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

export function totals(received: number, rows: Allocation[]) {
  const cash = rows.reduce((sum, row) => sum + row.amount_paise, 0);
  const tds = rows.reduce((sum, row) => sum + row.tds_paise, 0);
  return { cash, tds, left: received - cash };
}

/** Why these rows can't be applied, or null when they can. */
export function splitProblem(
  received: number,
  rows: Allocation[],
  invoices: OpenInvoice[],
): string | null {
  const used = rows.filter((row) => row.amount_paise > 0 || row.tds_paise > 0);
  if (used.length === 0) return "Enter an amount against at least one invoice.";
  for (const row of used) {
    const invoice = invoices.find((i) => i.invoice_id === row.invoice_id);
    if (!invoice) return "One of these invoices is no longer open.";
    if (row.amount_paise === 0) return `${invoice.number}: TDS needs a payment with it.`;
    if (row.amount_paise + row.tds_paise > invoice.open_paise) {
      return `${invoice.number}: payment plus TDS is more than what is owed.`;
    }
  }
  if (totals(received, used).left < 0) return "You've applied more than was received.";
  return null;
}

/** Fills invoices by due date until the money runs out. Never adds TDS. */
export function oldestFirst(received: number, invoices: OpenInvoice[]): Allocation[] {
  let left = received;
  return [...invoices]
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .flatMap((invoice) => {
      const amount_paise = Math.min(left, invoice.open_paise);
      left -= amount_paise;
      return amount_paise > 0
        ? [{ invoice_id: invoice.invoice_id, amount_paise, tds_paise: 0 }]
        : [];
    });
}
