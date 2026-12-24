import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getChaseQueue } from "@/lib/services/dashboard";
import type { ChaseQueue, ChaseQueueItem } from "@/lib/schemas/dashboard";

/**
 * The Chasing page's queue, 50 at a time (the contract max per request).
 *
 * Its own key, not `dashboardQueryKeys.chaseQueue`, so the Dashboard widget's
 * 6-row result never overwrites it in the cache; both are invalidated together
 * after a chase. The Chasing layout and the approval queue share this query.
 */
export const chasingQueueKey = ["dashboard", "chase-queue", "full"] as const;
export const CHASING_PAGE_SIZE = 50;

/** The next page's offset, or `undefined` once the queue is fully loaded. */
export function nextChasingOffset(last: ChaseQueue, pages: readonly ChaseQueue[]) {
  const offset = pages.length * CHASING_PAGE_SIZE;
  return last.items.length === CHASING_PAGE_SIZE && offset < last.total_eligible
    ? offset
    : undefined;
}

/** Pages through the ranked chase queue; `query.fetchNextPage()` loads the next 50. */
export function useChasingQueue() {
  const query = useInfiniteQuery({
    queryKey: chasingQueueKey,
    queryFn: ({ pageParam }) => getChaseQueue(CHASING_PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: nextChasingOffset,
    retry: false,
  });

  // The ranking can shift between page loads, so an invoice may appear twice.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: ChaseQueueItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.invoice_id)) continue;
        seen.add(item.invoice_id);
        out.push(item);
      }
    }
    return out;
  }, [query.data]);

  const totalEligible = query.data?.pages.at(-1)?.total_eligible ?? 0;
  return { query, items, totalEligible };
}
