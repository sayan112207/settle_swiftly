import { z } from "zod";

import { matchCredit, type SeenPayment } from "@/lib/payments/match";
import type { MoneyEvent, PaymentQueue, QueueStatus } from "@/lib/schemas/payment-queue";
import { ApiError, fetchAllPages, validationError, type Caller } from "@/lib/services/api.server";
import { toPaise } from "@/lib/services/dashboard-rules";

/** Server side of the payment matching queue. Writes go through the RPCs. */

const MAX_PAISE = 999_999_999_999_999;
const RESOLVED_CAP = 100;
const paise = z.number().int().min(0).max(MAX_PAISE);
const uuid = z.string().uuid();

export const addPaymentSchema = z.object({
  account_id: uuid,
  amount_paise: paise.min(1, "Enter an amount."),
  received_on: z.string().date("Enter the date the money arrived."),
  utr: z.string().max(80, "Keep the reference under 80 characters.").default(""),
});

export const applySchema = z.object({
  account_id: uuid,
  allocations: z
    .array(z.object({ invoice_id: uuid, amount_paise: paise.min(1), tds_paise: paise }))
    .min(1, "Enter an amount against at least one invoice.")
    .max(20, "Apply to 20 invoices at most at a time."),
});

export const reverseSchema = z.object({ books_acknowledged: z.boolean() });
export const dismissSchema = z.object({
  reason: z.string().trim().min(1, "Add a reason.").max(200, "Keep it under 200 characters."),
});

export function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

/** An id in the URL that can't be one is a payment that isn't there, not a 500. */
export function eventId(value: string): string {
  if (!uuid.safeParse(value).success) {
    throw new ApiError(404, "payment_not_found", "That payment is no longer in the queue.");
  }
  return value;
}

export async function recordPayment(caller: Caller, input: z.infer<typeof addPaymentSchema>) {
  const { data, error } = await caller.supabase.rpc("payment_record", {
    p_org: caller.orgId,
    p_account: input.account_id,
    p_amount_paise: input.amount_paise,
    p_received_on: input.received_on,
    p_reference: input.utr,
  });
  if (error) throw error;
  return { id: data };
}

export async function applyEvent(caller: Caller, id: string, input: z.infer<typeof applySchema>) {
  const { data, error } = await caller.supabase.rpc("payment_apply_event", {
    p_org: caller.orgId,
    p_event: id,
    p_account: input.account_id,
    p_allocations: input.allocations,
  });
  if (error) throw error;
  return { status: data };
}

export async function reverseEvent(caller: Caller, id: string, booksAcknowledged: boolean) {
  const { error } = await caller.supabase.rpc("payment_reverse", {
    p_org: caller.orgId,
    p_event: id,
    p_books_acknowledged: booksAcknowledged,
  });
  if (error) throw error;
}

export async function dismissEvent(caller: Caller, id: string, reason: string) {
  const { error } = await caller.supabase.rpc("payment_dismiss", {
    p_org: caller.orgId,
    p_event: id,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function keepOnAccount(caller: Caller, id: string) {
  const { error } = await caller.supabase.rpc("payment_keep_on_account", {
    p_org: caller.orgId,
    p_event: id,
  });
  if (error) throw error;
}

type EventRow = {
  id: string;
  amount_paise: number;
  applied_paise: number;
  paid_on: string;
  method: string | null;
  bank_reference: string | null;
  payer_note: string | null;
  hint_account_id: string | null;
  status: string;
};

type InvoiceRow = {
  id: string;
  account_id: string;
  invoice_number: string;
  amount: number;
  due_date: string;
  status: string;
};

type PaymentRow = {
  id: string;
  invoice_id: string;
  amount: number;
  tds_amount: number;
  paid_on: string;
  reference: string | null;
  money_event_id: string | null;
};

const EVENT_COLUMNS =
  "id, amount_paise, applied_paise, paid_on, method, bank_reference, payer_note, " +
  "hint_account_id, status";

const TABS: Record<string, QueueStatus> = {
  confident: "confident",
  needs_review: "review",
  reversed: "review",
  unmatched: "unmatched",
  applied: "applied",
  on_account: "on_account",
};

/** Which of these payments have reached, or may have reached, the books. */
export async function paymentsInBooks(caller: Caller, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const tables = ["tally_writes", "zoho_writes", "quickbooks_writes"] as const;
  for (let from = 0; from < ids.length; from += 100) {
    const chunk = ids.slice(from, from + 100);
    await Promise.all(
      tables.map(async (table) => {
        const { data, error } = await caller.supabase
          .from(table)
          .select("payment_id, status")
          .eq("org_id", caller.orgId)
          .in("payment_id", chunk);
        if (error) throw error;
        for (const row of data ?? []) {
          // Same test as payment_reverse, so the screen asks exactly when it must.
          if (row.payment_id && ["sent", "unknown", "confirmed"].includes(row.status)) {
            found.add(row.payment_id);
          }
        }
      }),
    );
  }
  return found;
}

async function loadEvents(caller: Caller): Promise<EventRow[]> {
  const base = () =>
    caller.supabase.from("money_events").select(EVENT_COLUMNS).eq("org_id", caller.orgId);
  const unresolved = fetchAllPages<unknown>((from, to) =>
    base()
      .in("status", ["confident", "needs_review", "unmatched", "reversed"])
      .order("paid_on", { ascending: false })
      .order("id")
      .range(from, to),
  );
  const newest = async (status: string) => {
    const { data, error } = await base()
      .eq("status", status)
      .order("paid_on", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(RESOLVED_CAP);
    if (error) throw error;
    return (data ?? []) as unknown[];
  };
  const lists = await Promise.all([unresolved, newest("applied"), newest("on_account")]);
  return lists.flat() as EventRow[];
}

export async function buildPaymentQueue(caller: Caller): Promise<PaymentQueue> {
  const [events, accounts, invoices, payments] = await Promise.all([
    loadEvents(caller),
    fetchAllPages((from, to) =>
      caller.supabase
        .from("accounts")
        .select("id, name, tds_section, tds_rate, archived_at")
        .eq("org_id", caller.orgId)
        .order("name")
        .order("id")
        .range(from, to),
    ),
    fetchAllPages((from, to) =>
      caller.supabase
        .from("invoices")
        .select("id, account_id, invoice_number, amount, due_date, status")
        .eq("org_id", caller.orgId)
        .eq("currency", "INR")
        .order("id")
        .range(from, to),
    ) as Promise<InvoiceRow[]>,
    fetchAllPages((from, to) =>
      caller.supabase
        .from("payments")
        .select("id, invoice_id, amount, tds_amount, paid_on, reference, money_event_id")
        .eq("org_id", caller.orgId)
        .order("id")
        .range(from, to),
    ) as Promise<PaymentRow[]>,
  ]);

  const settled = new Map<string, number>();
  const byEvent = new Map<string, PaymentRow[]>();
  for (const p of payments) {
    const total = toPaise(p.amount) + toPaise(p.tds_amount);
    settled.set(p.invoice_id, (settled.get(p.invoice_id) ?? 0) + total);
    if (p.money_event_id) {
      byEvent.set(p.money_event_id, [...(byEvent.get(p.money_event_id) ?? []), p]);
    }
  }

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const open = invoices
    .filter((i) => !["void", "draft", "written_off"].includes(i.status))
    .map((i) => ({
      invoice_id: i.id,
      account_id: i.account_id,
      number: i.invoice_number,
      due_date: i.due_date,
      gross_paise: toPaise(i.amount),
      open_paise: toPaise(i.amount) - (settled.get(i.id) ?? 0),
    }))
    .filter((i) => i.open_paise > 0 && accountById.get(i.account_id)?.archived_at === null);

  const inBooks = await paymentsInBooks(
    caller,
    events.flatMap((e) => (byEvent.get(e.id) ?? []).map((p) => p.id)),
  );

  const seenElsewhere = (event: EventRow): SeenPayment[] => [
    ...payments
      .filter((p) => p.money_event_id !== event.id)
      .map((p) => ({
        invoice_id: p.invoice_id,
        amount_paise: toPaise(p.amount),
        paid_on: p.paid_on,
        reference: p.reference ?? "",
      })),
    // Two entries of one credit that neither has applied yet.
    ...events
      .filter((e) => e.id !== event.id && e.status !== "reversed")
      .map((e) => ({
        invoice_id: null,
        amount_paise: e.amount_paise,
        paid_on: e.paid_on,
        reference: e.bank_reference ?? "",
      })),
  ];

  const view = events.map((event): MoneyEvent => {
    const account = event.hint_account_id ? accountById.get(event.hint_account_id) : undefined;
    const applied = byEvent.get(event.id) ?? [];
    const status = TABS[event.status] ?? "review";
    const left = event.amount_paise - event.applied_paise;
    const numbers = applied
      .map((p) => invoiceById.get(p.invoice_id)?.invoice_number ?? "an invoice")
      .join(", ");

    let suggested: MoneyEvent["suggested"] = [];
    let reason: string;
    if (status === "applied") {
      reason = `Applied to ${numbers}.`;
    } else if (status === "on_account") {
      reason = numbers ? `Applied to ${numbers}. The rest is kept on account.` : "Kept on account.";
    } else if (event.applied_paise > 0) {
      reason = `Part applied to ${numbers}. The rest still needs a decision.`;
    } else if (!account) {
      reason = "We couldn't tell which client this is from.";
    } else {
      const rate =
        account.tds_section === "None" || account.tds_rate === null
          ? null
          : Number(account.tds_rate);
      const match = matchCredit(
        {
          amount_paise: left,
          received_on: event.paid_on,
          reference: event.bank_reference ?? "",
          note: event.payer_note ?? "",
        },
        open.filter((i) => i.account_id === account.id),
        rate,
        seenElsewhere(event),
      );
      suggested = match.suggested;
      reason =
        event.status === "reversed"
          ? "Reversed. Apply it again or keep it on account."
          : match.reason;
    }

    return {
      id: event.id,
      account_id: event.hint_account_id,
      account_name: account?.name ?? null,
      amount_paise: event.amount_paise,
      applied_paise: event.applied_paise,
      received_on: event.paid_on,
      method: event.method ?? "",
      utr: event.bank_reference ?? "",
      narration: event.payer_note ?? "",
      status,
      reason,
      suggested,
      applied: applied.map((p) => ({
        invoice_id: p.invoice_id,
        amount_paise: toPaise(p.amount),
        tds_paise: toPaise(p.tds_amount),
      })),
      in_books: applied.some((p) => inBooks.has(p.id)),
    };
  });

  return {
    events: view,
    invoices: open.map(({ gross_paise: _gross, ...invoice }) => invoice),
    accounts: accounts
      .filter((a) => a.archived_at === null)
      .map((a) => ({ account_id: a.id, name: a.name })),
  };
}
