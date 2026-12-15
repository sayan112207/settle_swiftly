/**
 * Write-back: posting a payment recorded in Settle Swiftly into Tally as a
 * receipt voucher.
 *
 * A write is only attempted after an owner or admin approves it. Every voucher
 * carries our marker in its narration, so when we can't tell whether Tally
 * took it (the connection dropped mid-request), we search for the marker
 * before trying again, and never post the same receipt twice.
 *
 * The write is only `confirmed` when the next pull reads the voucher back
 * with our marker (`tally_apply_batch`), which also links it to our payment.
 */
import { z } from "zod";

import { parseImportResult, parseMarkerSearch } from "./map";
import { findVoucherByMarkerRequest, receiptVoucherRequest } from "./requests";
import type { TallyTransport } from "./sync";

/** What `tally_queue_receipt` stores in `tally_writes.payload`. */
export const receiptPayloadSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  party_ledger: z.string().min(1),
  deposit_ledger: z.string().min(1),
  bill_reference: z.string().min(1),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  narration: z.string(),
});

export type PendingWrite = {
  id: string;
  marker: string;
  status: "queued" | "unknown";
  payload: unknown;
};

export type WriteOutcome =
  /** Tally created the voucher. Confirmed when the next pull reads it back. */
  | { status: "sent"; voucherGuid: string | null }
  /** Tally refused it; a person has to fix something in Tally or here. */
  | { status: "failed"; error: string }
  /** We can't tell whether Tally took it. Searched for before any retry. */
  | { status: "unknown"; error: string }
  /** Nothing reached Tally (connector offline, Tally closed). Try next pass. */
  | { status: "queued"; error: string };

/**
 * Transport failures that prove the request never reached Tally: no socket
 * at the gateway, a refused dial at the connector, a full connector queue, or
 * the wrong company open (checked before anything is sent). A request that
 * was sent and then lost its answer (`connection_lost`, `no_reply`,
 * `timeout`) is not here: it may have landed, so it becomes `unknown`.
 */
const NOT_DELIVERED = new Set(["connector_offline", "tally_unreachable", "busy", "wrong_company"]);

/** The error code a transport failure carries, if any. */
function failureCode(failure: unknown): string | null {
  if (failure && typeof failure === "object" && "code" in failure) {
    const code = (failure as { code: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

/** A short, human message for a failure. */
function failureMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : "Tally didn't answer.";
}

/**
 * Posts one approved write, or finds out what happened to an earlier attempt.
 * Never throws: every result is a status for `tally_set_write_status`.
 */
export async function pushWrite(
  transport: TallyTransport,
  company: string,
  write: PendingWrite,
  today: string,
): Promise<WriteOutcome> {
  const parsed = receiptPayloadSchema.safeParse(write.payload);
  if (!parsed.success) return { status: "failed", error: "The receipt is incomplete." };
  const payload = parsed.data;
  // Until the marker search has answered, an earlier attempt may have landed,
  // so no failure can put the write back to `queued`.
  let searched = write.status !== "unknown";

  try {
    if (write.status === "unknown") {
      const range = { from: payload.date, to: today < payload.date ? payload.date : today };
      const found = parseMarkerSearch(
        await transport(findVoucherByMarkerRequest(company, write.marker, range)),
        write.marker,
      );
      if (found) return { status: "sent", voucherGuid: found };
      searched = true;
    }

    const reply = await transport(
      receiptVoucherRequest(company, {
        marker: write.marker,
        date: payload.date,
        partyLedger: payload.party_ledger,
        depositLedger: payload.deposit_ledger,
        billReference: payload.bill_reference,
        amount: payload.amount,
        narration: payload.narration,
      }),
    );
    const result = parseImportResult(reply);
    if (result.created === 1 && result.errors === 0) {
      return { status: "sent", voucherGuid: null };
    }
    if (result.errors > 0 || result.lineErrors.length > 0) {
      return {
        status: "failed",
        error: (result.lineErrors.join(" ") || "Tally refused the receipt.").slice(0, 500),
      };
    }
    return { status: "unknown", error: "Tally didn't say whether it created the receipt." };
  } catch (failure) {
    const code = failureCode(failure);
    if (searched && code && NOT_DELIVERED.has(code))
      return { status: "queued", error: failureMessage(failure) };
    return { status: "unknown", error: failureMessage(failure) };
  }
}
