import type { QueryClient } from "@tanstack/react-query";

import { paymentQueueKey } from "@/lib/services/payment-queue";

/**
 * After a payment is allocated, reversed, dismissed or added, every figure
 * built from payments is stale: the account's tabs and list row, the
 * dashboard, the invoices list and the Payments page queue.
 */
export function invalidateAfterPaymentChange(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ["accounts"] });
  void client.invalidateQueries({ queryKey: ["dashboard"] });
  void client.invalidateQueries({ queryKey: ["invoices"] });
  void client.invalidateQueries({ queryKey: paymentQueueKey });
}
