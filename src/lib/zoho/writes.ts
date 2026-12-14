/**
 * Write-back: posting a payment recorded in Settle Swiftly into Zoho Books as a
 * customer payment applied to its invoice.
 *
 * Only after an owner or admin approves it. Each payment carries our
 * reference (`SS-XXXXXXXXXXXX`) as Zoho's `reference_number`. When we can't
 * tell whether Zoho took a payment (timeout, 5xx), we look the reference up
 * before posting again, so it is never posted twice.
 */
import { z } from "zod";

import { ZohoApiError, type ZohoClient } from "./client";

/** What `zoho_queue_payment` stores in `zoho_writes.payload`. */
export const paymentPayloadSchema = z.object({
  customer_id: z.string().regex(/^\d{1,30}$/),
  invoice_id: z.string().regex(/^\d{1,30}$/),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_mode: z.string().min(1),
  description: z.string().max(500),
});

export type PendingZohoWrite = {
  id: string;
  reference: string;
  status: "queued" | "unknown";
  payload: unknown;
};

export type ZohoWriteOutcome =
  | { status: "confirmed"; zohoPaymentId: string }
  | { status: "failed"; error: string }
  | { status: "unknown"; error: string }
  | { status: "queued"; error: string };

/** Errors that mean the request never reached Zoho, or Zoho said "later". */
const TRY_LATER = new Set(["budget", "daily_limit", "rate_limited", "unauthorized"]);

/** Finds a payment Zoho already holds under our reference. */
export async function findPaymentByReference(
  client: ZohoClient,
  reference: string,
): Promise<string | null> {
  const reply = await client.get("/customerpayments", { reference_number: reference });
  // The docs show both spellings of the list's key; accept either.
  const raw = reply["customerpayments"] ?? reply["customer_payments"];
  const list = Array.isArray(raw) ? (raw as unknown[]) : [];
  for (const item of list) {
    const row = item as { payment_id?: unknown; reference_number?: unknown };
    if (row.reference_number === reference && row.payment_id !== undefined)
      return String(row.payment_id);
  }
  return null;
}

/** Posts one approved write, or finds out what happened to an earlier attempt. Never throws. */
export async function pushPayment(
  client: ZohoClient,
  write: PendingZohoWrite,
  depositAccountId: string | null,
): Promise<ZohoWriteOutcome> {
  const parsed = paymentPayloadSchema.safeParse(write.payload);
  if (!parsed.success) return { status: "failed", error: "The payment is incomplete." };
  const p = parsed.data;

  try {
    if (write.status === "unknown") {
      const existing = await findPaymentByReference(client, write.reference);
      if (existing) return { status: "confirmed", zohoPaymentId: existing };
    }
  } catch (error) {
    return { status: "unknown", error: describe(error) };
  }

  try {
    const reply = await client.post("/customerpayments", {
      customer_id: p.customer_id,
      payment_mode: p.payment_mode,
      amount: Number(p.amount),
      date: p.date,
      reference_number: write.reference,
      description: p.description,
      invoices: [{ invoice_id: p.invoice_id, amount_applied: Number(p.amount) }],
      ...(depositAccountId ? { account_id: depositAccountId } : {}),
    });
    const payment = reply["payment"] as { payment_id?: unknown } | undefined;
    if (payment?.payment_id === undefined) {
      return { status: "unknown", error: "Zoho accepted the payment but sent no payment id." };
    }
    return { status: "confirmed", zohoPaymentId: String(payment.payment_id) };
  } catch (error) {
    if (error instanceof ZohoApiError) {
      if (TRY_LATER.has(error.kind)) return { status: "queued", error: error.message };
      if (error.kind === "rejected" || error.kind === "not_found") {
        return { status: "failed", error: error.message.slice(0, 500) };
      }
    }
    // The POST may have landed. Look straight away, so an uncertain write is
    // usually settled in the same pass; if the lookup fails too, the next pass
    // looks again before posting.
    try {
      const landed = await findPaymentByReference(client, write.reference);
      if (landed) return { status: "confirmed", zohoPaymentId: landed };
    } catch {
      // Still unknown.
    }
    return { status: "unknown", error: describe(error) };
  }
}

/** A short message for a failure. */
function describe(error: unknown): string {
  return (error instanceof Error ? error.message : "Zoho didn't answer.").slice(0, 500);
}
