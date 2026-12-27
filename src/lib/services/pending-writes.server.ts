import { z } from "zod";

import type { Caller } from "@/lib/services/api.server";

/** A payment waiting to be posted to an accounting system, as Settings lists it. */
export type PendingWriteRow = {
  id: string;
  status: "awaiting_approval" | "failed";
  invoice_number: string;
  account_name: string;
  amount: string;
  currency: string;
  paid_on: string | null;
  last_error: string | null;
};

/** The newest writes that still need a person: waiting for approval, or failed. */
export async function listPendingWrites(
  caller: Caller,
  table: "tally_writes" | "zoho_writes" | "quickbooks_writes",
): Promise<{ writes: PendingWriteRow[] }> {
  const { data, error } = await caller.supabase
    .from(table)
    .select("id, status, last_error, invoice_id, payment_id")
    .eq("org_id", caller.orgId)
    .in("status", ["awaiting_approval", "failed"])
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  const rows = data ?? [];
  if (rows.length === 0) return { writes: [] };

  const [invoices, payments] = await Promise.all([
    caller.supabase
      .from("invoices")
      .select("id, invoice_number, currency, amount, accounts(name)")
      .in(
        "id",
        rows.map((row) => row.invoice_id),
      ),
    caller.supabase
      .from("payments")
      .select("id, amount, paid_on")
      .in(
        "id",
        rows.flatMap((row) => (row.payment_id ? [row.payment_id] : [])),
      ),
  ]);
  if (invoices.error) throw invoices.error;
  if (payments.error) throw payments.error;

  return {
    writes: rows.map((row) => {
      const invoice = invoices.data?.find((i) => i.id === row.invoice_id);
      const payment = payments.data?.find((p) => p.id === row.payment_id);
      return {
        id: row.id,
        status: row.status as PendingWriteRow["status"],
        invoice_number: invoice?.invoice_number ?? "—",
        account_name: (invoice?.accounts as { name: string } | null)?.name ?? "—",
        amount: payment ? String(payment.amount) : "",
        currency: invoice?.currency ?? "INR",
        paid_on: payment?.paid_on ?? null,
        last_error: row.last_error,
      };
    }),
  };
}

/** Where one payment stands in one accounting system: its newest write. */
export async function listPaymentWrites(
  caller: Caller,
  table: "tally_writes" | "zoho_writes" | "quickbooks_writes",
  paymentIds: string[],
): Promise<{ writes: { payment_id: string; status: string; last_error: string | null }[] }> {
  if (paymentIds.length === 0) return { writes: [] };
  const { data, error } = await caller.supabase
    .from(table)
    .select("payment_id, status, last_error")
    .eq("org_id", caller.orgId)
    .in("payment_id", paymentIds)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const newest = new Map<string, { status: string; last_error: string | null }>();
  for (const row of data ?? []) {
    if (row.payment_id && !newest.has(row.payment_id)) newest.set(row.payment_id, row);
  }
  return {
    writes: [...newest].map(([payment_id, row]) => ({
      payment_id,
      status: row.status,
      last_error: row.last_error,
    })),
  };
}

/** The `payment_ids` query value: up to 100 UUIDs, anything else dropped. */
export function paymentIdsParam(value: string): string[] {
  return value
    .split(",")
    .filter((id) => z.string().uuid().safeParse(id).success)
    .slice(0, 100);
}
