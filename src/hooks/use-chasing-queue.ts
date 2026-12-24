import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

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

/**
 * Where the next page starts, or `undefined` once the queue is fully loaded.
 * Each page starts on the previous page's last row, so the shared row shows
 * whether the ranking shifted between the two requests.
 */
export function nextChasingOffset(last: ChaseQueue, lastStart: number) {
  return last.items.length === CHASING_PAGE_SIZE &&
    lastStart + CHASING_PAGE_SIZE < last.total_eligible
    ? lastStart + CHASING_PAGE_SIZE - 1
    : undefined;
}

/** True when some page does not start on the row the page before it ended on. */
export function rankingShifted(pages: readonly ChaseQueue[]) {
  return pages.some(
    (page, i) => i > 0 && page.items[0]?.invoice_id !== pages[i - 1]?.items.at(-1)?.invoice_id,
  );
}

/** Pages through the ranked chase queue; `query.fetchNextPage()` loads the next 50. */
export function useChasingQueue() {
  const query = useInfiniteQuery({
    queryKey: chasingQueueKey,
    queryFn: ({ pageParam }) => getChaseQueue(CHASING_PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, _pages, lastStart) => nextChasingOffset(last, lastStart),
    retry: false,
  });

  // An invoice paid or newly due between two loads shifts every row after it,
  // which would hide one at the page boundary. A refetch recomputes every
  // page's start from fresh results, so the pages line up again.
  const pages = query.data?.pages;
  const shifted = pages ? rankingShifted(pages) : false;
  // Not after a failed fetch: that would retry in a loop. The page's Retry clears the error.
  const { isFetching, isError, refetch } = query;
  useEffect(() => {
    if (shifted && !isFetching && !isError) void refetch();
  }, [shifted, isFetching, isError, refetch]);

  // Pages overlap by one row, and a shift can repeat more, so keep the first of each.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: ChaseQueueItem[] = [];
    for (const page of pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.invoice_id)) continue;
        seen.add(item.invoice_id);
        out.push(item);
      }
    }
    return out;
  }, [pages]);

  const totalEligible = pages?.at(-1)?.total_eligible ?? 0;
  return { query, items, totalEligible };
}
