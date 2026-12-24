import { describe, expect, test } from "bun:test";

import { CHASING_PAGE_SIZE, nextChasingOffset } from "@/hooks/use-chasing-queue";
import type { ChaseQueue, ChaseQueueItem } from "@/lib/schemas/dashboard";

const page = (count: number, total: number): ChaseQueue => ({
  total_eligible: total,
  items: Array.from({ length: count }, () => ({}) as ChaseQueueItem),
});

describe("nextChasingOffset", () => {
  test("asks for the next 50 while more are eligible", () => {
    const first = page(CHASING_PAGE_SIZE, 120);
    expect(nextChasingOffset(first, [first])).toBe(50);
    const second = page(CHASING_PAGE_SIZE, 120);
    expect(nextChasingOffset(second, [first, second])).toBe(100);
  });

  test("stops on a short page", () => {
    const last = page(20, 120);
    expect(nextChasingOffset(last, [page(50, 120), page(50, 120), last])).toBe(undefined);
  });

  test("stops when a full page reaches the total", () => {
    const only = page(CHASING_PAGE_SIZE, 50);
    expect(nextChasingOffset(only, [only])).toBe(undefined);
  });
});
