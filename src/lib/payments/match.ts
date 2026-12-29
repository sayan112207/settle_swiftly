/**
 * Suggests what a credit pays (payments spec §4). Nothing here applies money:
 * a person confirms every suggestion, and TDS is only ever proposed. All
 * amounts are integer paise.
 *
 * Built: D (possible duplicate), invoice number in the note, exact amount,
 * account total, and R8 (TDS shape). R1–R3 need payment links, R4–R7 and R9
 * virtual accounts; neither exists yet.
 */

export type MatchInvoice = {
  invoice_id: string;
  number: string;
  due_date: string;
  gross_paise: number;
  open_paise: number;
};

export type MatchCredit = {
  amount_paise: number;
  received_on: string;
  reference: string;
  note: string;
};

/** Money already recorded elsewhere, to spot the same credit twice. */
export type SeenPayment = {
  invoice_id: string | null;
  amount_paise: number;
  paid_on: string;
  reference: string;
};

export type Suggestion = {
  reason: string;
  suggested: { invoice_id: string; amount_paise: number; tds_paise: number }[];
  duplicate: boolean;
};

const DAY = 86_400_000;
const plain = (reason: string): Suggestion => ({ reason, suggested: [], duplicate: false });
const pay = (invoice_id: string, amount_paise: number, tds_paise = 0) => ({
  invoice_id,
  amount_paise,
  tds_paise,
});

/** The number as a whole token: `INV-42` is not found inside `INV-420` or `INV-0042`. */
function mentions(note: string, number: string): boolean {
  const escaped = number.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return false;
  return new RegExp(`(?<![A-Za-z0-9/-])${escaped}(?![A-Za-z0-9/-])`, "i").test(note);
}

/** TDS is usually worked on the pre-GST base, so both bases are tried. ₹1 either way. */
function tdsShaped(amount: number, invoice: MatchInvoice, rate: number): boolean {
  return [invoice.gross_paise, Math.round(invoice.gross_paise / 1.18)]
    .map((base) => Math.round((base * rate) / 100))
    .some((tds) => tds > 0 && Math.abs(invoice.open_paise - tds - amount) <= 100);
}

function propose(
  credit: MatchCredit,
  invoices: MatchInvoice[],
  tdsRate: number | null,
): Suggestion {
  const amount = credit.amount_paise;
  const open = invoices.filter((i) => i.open_paise > 0);
  if (open.length === 0) return plain("This client has no open invoices.");

  const named = open.filter((i) => mentions(credit.note, i.number));
  const only = named.length === 1 ? named[0] : undefined;
  if (only && amount <= only.open_paise) {
    return {
      reason: `The narration names ${only.number}.`,
      suggested: [pay(only.invoice_id, amount)],
      duplicate: false,
    };
  }

  const exact = open.filter((i) => i.open_paise === amount);
  if (exact.length === 1) {
    return {
      reason: `Amount matches ${exact[0]!.number} exactly.`,
      suggested: [pay(exact[0]!.invoice_id, amount)],
      duplicate: false,
    };
  }
  if (exact.length > 1) {
    return plain(`${exact.length} invoices are for exactly this amount. Choose one.`);
  }

  if (open.length > 1 && open.reduce((sum, i) => sum + i.open_paise, 0) === amount) {
    return {
      reason: "Amount matches everything this client owes.",
      suggested: [...open]
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
        .map((i) => pay(i.invoice_id, i.open_paise)),
      duplicate: false,
    };
  }

  if (tdsRate !== null && tdsRate > 0) {
    const shaped = open.filter((i) => tdsShaped(amount, i, tdsRate));
    if (shaped.length === 1) {
      const invoice = shaped[0]!;
      return {
        reason: `Looks like ${invoice.number} less TDS. Check the TDS before applying.`,
        suggested: [pay(invoice.invoice_id, amount, invoice.open_paise - amount)],
        duplicate: false,
      };
    }
  }

  return plain("Choose which invoices this pays.");
}

export function matchCredit(
  credit: MatchCredit,
  invoices: MatchInvoice[],
  tdsRate: number | null,
  seen: SeenPayment[],
): Suggestion {
  const result = propose(credit, invoices, tdsRate);
  const reference = credit.reference.trim().toLowerCase();
  if (reference && seen.some((p) => p.reference.trim().toLowerCase() === reference)) {
    return {
      ...result,
      reason: "Possible duplicate: this UTR is already recorded.",
      duplicate: true,
    };
  }
  const near = (p: SeenPayment) =>
    p.amount_paise === credit.amount_paise &&
    Math.abs(Date.parse(p.paid_on) - Date.parse(credit.received_on)) <= DAY &&
    result.suggested.some((s) => s.invoice_id === p.invoice_id);
  if (seen.some(near)) {
    return {
      ...result,
      reason: "Possible duplicate: the same amount is already recorded for this invoice.",
      duplicate: true,
    };
  }
  return result;
}
