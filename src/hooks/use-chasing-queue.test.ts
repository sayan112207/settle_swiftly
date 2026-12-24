import { describe, expect, test } from "bun:test";

import { CHASING_PAGE_SIZE, nextChasingOffset, rankingShifted } from "@/hooks/use-chasing-queue";
import type { ChaseQueue, ChaseQueueItem } from "@/lib/schemas/dashboard";

/** A page of ranked rows `from`..`from + count - 1`, ids `inv-<rank>`. */
const page = (from: number, count: number, total: number): ChaseQueue => ({
  total_eligible: total,
  items: Array.from(
    { length: count },
    (_, i) => ({ invoice_id: `inv-${from + i}` }) as ChaseQueueItem,
  ),
});

describe("nextChasingOffset", () => {
  test("starts the next page on the last row of this one", () => {
    expect(nextChasingOffset(page(0, CHASING_PAGE_SIZE, 120), 0)).toBe(49);
    expect(nextChasingOffset(page(49, CHASING_PAGE_SIZE, 120), 49)).toBe(98);
  });

  test("stops on a short page", () => {
    expect(nextChasingOffset(page(98, 22, 120), 98)).toBe(undefined);
  });

  test("stops when a full page reaches the total", () => {
    expect(nextChasingOffset(page(0, CHASING_PAGE_SIZE, 50), 0)).toBe(undefined);
  });
});

describe("rankingShifted", () => {
  test("pages that share their boundary row line up", () => {
    expect(rankingShifted([page(0, 50, 120), page(49, 50, 120)])).toBe(false);
  });

  test("a row removed above the boundary is caught", () => {
    // inv-0 was paid between loads, so page 2 now starts one row later.
    expect(rankingShifted([page(0, 50, 120), page(50, 50, 119)])).toBe(true);
  });

  test("an empty later page counts as shifted", () => {
    expect(rankingShifted([page(0, 50, 120), page(49, 0, 40)])).toBe(true);
  });
});
