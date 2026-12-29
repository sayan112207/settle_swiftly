import { getPublicEnv } from "@/lib/env.public";
import {
  paymentQueueSchema,
  type Allocation,
  type MoneyEvent,
  type PaymentQueue,
} from "@/lib/schemas/payment-queue";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";
import { sampleQueue } from "@/lib/services/payment-queue.mocks";

/**
 * Client access to the payment matching queue. Where the API isn't deployed,
 * the Payments page keeps its old view.
 */

const SOON = "Payment matching is coming soon.";
let store: PaymentQueue | null = null;
const mock = () => (store ??= sampleQueue());

export const paymentQueueKey = ["payment-queue"] as const;

/** `GET /payments/queue` */
export async function getPaymentQueue(): Promise<PaymentQueue> {
  if (getPublicEnv().useMocks) {
    await mockDelay();
    return structuredClone(mock());
  }
  return paymentQueueSchema.parse(await featureRequest("/payments/queue", {}, SOON));
}

async function post(path: string, payload: unknown, change: () => void) {
  if (!getPublicEnv().useMocks) {
    await featureWrite(path, "POST", payload, SOON);
    return;
  }
  await mockDelay();
  change();
}

const find = (id: string): MoneyEvent => {
  const event = mock().events.find((e) => e.id === id);
  if (!event) throw new Error("That payment is no longer in the queue.");
  return event;
};

/** `POST /payments/{eventId}/apply` */
export function applyPayment(eventId: string, accountId: string, allocations: Allocation[]) {
  return post(`/payments/${eventId}/apply`, { account_id: accountId, allocations }, () => {
    const event = find(eventId);
    const numbers = allocations.map((a) => a.invoice_id).join(", ");
    for (const a of allocations) {
      const invoice = mock().invoices.find((i) => i.invoice_id === a.invoice_id);
      if (invoice) invoice.open_paise -= a.amount_paise + a.tds_paise;
    }
    event.account_id = accountId;
    event.account_name = mock().accounts.find((a) => a.account_id === accountId)?.name ?? null;
    event.status = "applied";
    event.applied_paise = event.amount_paise;
    event.applied = allocations;
    event.suggested = [];
    const left = event.amount_paise - allocations.reduce((sum, a) => sum + a.amount_paise, 0);
    event.reason = `Applied to ${numbers}.${left > 0 ? " The rest is kept on account." : ""}`;
  });
}

/** `POST /payments/{eventId}/reverse` */
export function reversePayment(eventId: string, booksAcknowledged: boolean) {
  const payload = { books_acknowledged: booksAcknowledged };
  return post(`/payments/${eventId}/reverse`, payload, () => {
    const event = find(eventId);
    for (const a of event.applied) {
      const invoice = mock().invoices.find((i) => i.invoice_id === a.invoice_id);
      if (invoice) invoice.open_paise += a.amount_paise + a.tds_paise;
    }
    event.status = "review";
    event.applied = [];
    event.applied_paise = 0;
    event.in_books = false;
    event.reason = "Reversed. Apply it again or keep it on account.";
  });
}

/** `POST /payments/{eventId}/dismiss` */
export function dismissPayment(eventId: string, reason: string) {
  return post(`/payments/${eventId}/dismiss`, { reason }, () => {
    mock().events = mock().events.filter((e) => e.id !== eventId);
  });
}

export type ManualPayment = {
  account_id: string;
  amount_paise: number;
  received_on: string;
  utr: string;
};

/** `POST /payments/{eventId}/keep` */
export function keepPayment(eventId: string) {
  return post(`/payments/${eventId}/keep`, {}, () => {
    const event = find(eventId);
    event.status = "on_account";
    event.suggested = [];
    event.reason = "Kept on account.";
  });
}

/** `POST /payments` — money typed in from a bank statement. */
export function addPayment(input: ManualPayment) {
  return post("/payments", input, () => {
    const account = mock().accounts.find((a) => a.account_id === input.account_id);
    mock().events.unshift({
      ...input,
      id: `m${mock().events.length + 1}`,
      applied_paise: 0,
      account_name: account?.name ?? null,
      method: "Added by hand",
      narration: "",
      status: "review",
      reason: "Added by hand. Choose what it pays.",
      suggested: [],
      applied: [],
      in_books: false,
    });
  });
}
