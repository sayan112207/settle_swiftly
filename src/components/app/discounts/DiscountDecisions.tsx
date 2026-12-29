import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { AppButton } from "@/components/app/AppButton";
import { ClaimDialog } from "@/components/app/discounts/ClaimDialog";
import { OfferBadge } from "@/components/app/discounts/OfferBadge";
import { formatINR } from "@/lib/format";
import { discountsKey, getDiscounts } from "@/lib/services/discounts";

const money = (n: number) => formatINR(n.toFixed(2));

/** Payments page: discounts waiting for a yes or no. Absent when there are none. */
export function DiscountDecisions({ isOwner }: { isOwner: boolean }) {
  const query = useQuery({ queryKey: discountsKey, queryFn: getDiscounts, retry: false });
  const [openId, setOpenId] = useState<string | null>(null);
  const waiting = query.data?.offers.filter((o) => o.state === "claimed" || o.state === "late");
  if (!query.data || !waiting || waiting.length === 0) return null;
  const open = waiting.find((o) => o.id === openId);

  return (
    <section className="overflow-hidden rounded-card border border-hairline bg-card">
      <h2 className="border-b border-hairline px-4 py-3 text-body font-bold text-fg">
        Discounts to decide ({waiting.length})
      </h2>
      <ul>
        {waiting.map((offer) => (
          <li
            key={offer.id}
            className="flex flex-wrap items-center gap-3 border-b border-hairline px-4 py-3 last:border-b-0"
          >
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold text-fg">{offer.account_name}</p>
              <p className="tnum text-prose text-fg-soft">
                {offer.invoice_number} · {money(offer.paid)} received · {money(offer.amount)}{" "}
                discount
              </p>
            </div>
            <OfferBadge offer={offer} today={query.data.today} />
            <AppButton variant="secondary" onClick={() => setOpenId(offer.id)}>
              Review
            </AppButton>
          </li>
        ))}
      </ul>
      {open ? (
        <ClaimDialog
          offer={open}
          policy={query.data.policy}
          isOwner={isOwner}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </section>
  );
}
