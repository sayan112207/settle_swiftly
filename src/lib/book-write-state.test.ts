import { describe, expect, test } from "bun:test";

import { bookState } from "./book-write-state";

describe("bookState", () => {
  test("offers Send only when it cannot double-post", () => {
    expect(bookState(undefined).canSend).toBe(true);
    expect(bookState("failed").canSend).toBe(true);
    expect(bookState("cancelled").canSend).toBe(true);
    for (const status of ["awaiting_approval", "queued", "sent", "confirmed", "unknown", "new"]) {
      expect(bookState(status).canSend).toBe(false);
    }
  });
});
