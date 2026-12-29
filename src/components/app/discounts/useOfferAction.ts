import { useMutation, useQueryClient } from "@tanstack/react-query";

import { discountsKey, sendOfferAction, type OfferAction } from "@/lib/services/discounts";
import { invoicesQueryKeys } from "@/lib/services/invoices";

/** One decision about an invoice's offer, refreshing what it changes. */
export function useOfferAction(invoiceId: string, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (command: OfferAction) => sendOfferAction(invoiceId, command),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: discountsKey }),
        // Applying a discount closes the invoice.
        client.invalidateQueries({ queryKey: invoicesQueryKeys.list("").slice(0, 2) }),
      ]);
      onDone?.();
    },
  });
}
