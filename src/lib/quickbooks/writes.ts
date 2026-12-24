/**
 * Write-back: posting a payment recorded in Settle Swiftly into QuickBooks as
 * a Payment applied to its invoice.
 *
 * Only after an owner or admin approves it. Two guards against posting twice:
 * - Intuit's `requestid`: the write's id goes with every POST, and QuickBooks
 *   answers a repeat of the same id with the first result instead of a second
 *   payment.
 * - Our reference (`SS-XXXXXXXXXXXX`) as the payment's PaymentRefNum. When we
 *   can't tell whether QuickBooks took a payment (timeout, 5xx), we look for
 *   it before posting again.
 */
import { z } from "zod";

import { QuickBooksApiError, quoteQuery, type QuickBooksClient } from "./client";
import { mapPaymentRefs } from "./map";

/** What `quickbooks_queue_payment` stores in `quickbooks_writes.payload`. */
export const paymentPayloadSchema = z.object({
  customer_id: z.string().regex(/^\d{1,30}$/),
  invoice_id: z.string().regex(/^\d{1,30}$/),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method_id: z
    .string()
    .regex(/^\d{1,30}$/)
    .nullable(),
  note: z.string().max(500),
});

export type PendingQuickBooksWrite = {
  id: string;
  reference: string;
  status: "queued" | "unknown";
  payload: unknown;
};

export type QuickBooksWriteOutcome =
  | { status: "confirmed"; quickBooksPaymentId: string }
  | { status: "failed"; error: string }
  | { status: "unknown"; error: string }
  | { status: "queued"; error: string };

/** Errors that mean the request never reached QuickBooks, or QuickBooks said "later". */
const TRY_LATER = new Set(["budget", "rate_limited", "unauthorized"]);

/**
 * Finds a payment QuickBooks already holds under our reference. QuickBooks
 * can't filter on PaymentRefNum, so this reads the customer's payments on
 * that date and matches the reference here.
 */
export async function findPaymentByReference(
  client: QuickBooksClient,
  input: { customerId: string; date: string; reference: string },
): Promise<string | null> {
  const rows = await client.query(
    `SELECT * FROM Payment WHERE CustomerRef = ${quoteQuery(input.customerId)} AND TxnDate = ${quoteQuery(input.date)} MAXRESULTS 1000`,
    "Payment",
  );
  return mapPaymentRefs(rows).find((p) => p.reference === input.reference)?.id ?? null;
}

/** Posts one approved write, or finds out what happened to an earlier attempt. Never throws. */
export async function pushPayment(
  client: QuickBooksClient,
  write: PendingQuickBooksWrite,
  depositAccountId: string | null,
): Promise<QuickBooksWriteOutcome> {
  const parsed = paymentPayloadSchema.safeParse(write.payload);
  if (!parsed.success) return { status: "failed", error: "The payment is incomplete." };
  const p = parsed.data;
  const lookup = { customerId: p.customer_id, date: p.date, reference: write.reference };

  try {
    if (write.status === "unknown") {
      const existing = await findPaymentByReference(client, lookup);
      if (existing) return { status: "confirmed", quickBooksPaymentId: existing };
    }
  } catch (error) {
    return { status: "unknown", error: describe(error) };
  }

  try {
    const reply = await client.post(
      "payment",
      {
        CustomerRef: { value: p.customer_id },
        TotalAmt: Number(p.amount),
        TxnDate: p.date,
        PaymentRefNum: write.reference,
        PrivateNote: p.note,
        Line: [
          {
            Amount: Number(p.amount),
            LinkedTxn: [{ TxnId: p.invoice_id, TxnType: "Invoice" }],
          },
        ],
        ...(p.payment_method_id ? { PaymentMethodRef: { value: p.payment_method_id } } : {}),
        ...(depositAccountId ? { DepositToAccountRef: { value: depositAccountId } } : {}),
      },
      { requestid: write.id },
    );
    const payment = reply["Payment"] as { Id?: unknown } | undefined;
    if (payment?.Id === undefined) {
      return { status: "unknown", error: "QuickBooks accepted the payment but sent no id." };
    }
    return { status: "confirmed", quickBooksPaymentId: String(payment.Id) };
  } catch (error) {
    if (error instanceof QuickBooksApiError) {
      if (TRY_LATER.has(error.kind)) return { status: "queued", error: error.message };
      if (error.kind === "rejected" || error.kind === "not_found") {
        return { status: "failed", error: error.message.slice(0, 500) };
      }
    }
    // The POST may have landed. Look straight away, so an uncertain write is
    // usually settled in the same pass; if the lookup fails too, the next pass
    // looks again before posting.
    try {
      const landed = await findPaymentByReference(client, lookup);
      if (landed) return { status: "confirmed", quickBooksPaymentId: landed };
    } catch {
      // Still unknown.
    }
    return { status: "unknown", error: describe(error) };
  }
}

/** A short message for a failure. */
function describe(error: unknown): string {
  return (error instanceof Error ? error.message : "QuickBooks didn't answer.").slice(0, 500);
}
