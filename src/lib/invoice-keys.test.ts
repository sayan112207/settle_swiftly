import { describe, expect, test } from "bun:test";

import { invoiceKey, normalizeAccount } from "./invoice-keys";

describe("normalizeAccount", () => {
  test("ignores case and spacing", () => {
    expect(normalizeAccount("  Sharma   Test TRADERS ")).toBe("sharma test traders");
  });
});

describe("invoiceKey", () => {
  const base = { account_id: "acc-1", account_name: "", invoice_number: "INV-T-001" };

  test("matches the same number written differently for one account", () => {
    expect(invoiceKey({ ...base, invoice_number: " inv-t-001 " })).toBe(invoiceKey(base));
  });

  test("differs between accounts", () => {
    expect(invoiceKey({ ...base, account_id: "acc-2" }) === invoiceKey(base)).toBe(false);
  });

  test("keys a not-yet-created account on its normalised name", () => {
    const a = invoiceKey({ account_id: "", account_name: "New  Co", invoice_number: "1" });
    const b = invoiceKey({ account_id: "", account_name: "new co", invoice_number: "1" });
    expect(a).toBe(b);
    expect(a === null).toBe(false);
  });

  test("is null when there is nothing to compare", () => {
    expect(invoiceKey({ ...base, invoice_number: "  " })).toBeNull();
    expect(invoiceKey({ account_id: "", account_name: "", invoice_number: "1" })).toBeNull();
  });
});
