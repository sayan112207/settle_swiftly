import { describe, expect, test } from "bun:test";

import { connectResultMessage } from "./integration-results";

describe("connectResultMessage", () => {
  test("says nothing without a callback", () => {
    expect(connectResultMessage(undefined, undefined)).toBeNull();
  });

  test("marks a successful connect and words failures, known or not", () => {
    expect(connectResultMessage("zoho", "connected")?.ok).toBe(true);
    expect(connectResultMessage("quickbooks", "denied")?.message).toContain("QuickBooks");
    expect(connectResultMessage("zoho", "exchange_failed")).toEqual({
      ok: false,
      message: "Couldn't connect Zoho Books. Please try again.",
    });
  });
});
