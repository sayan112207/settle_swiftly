import { describe, expect, test } from "bun:test";

import {
  invoiceKey,
  normalizeAccount,
  SAVED_DUPLICATE_ERROR,
  withSavedCheck,
} from "./invoice-keys";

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

  test("strips edge underscores as the database does", () => {
    expect(invoiceKey({ ...base, invoice_number: "_INV-T-001_" })).toBe(invoiceKey(base));
  });

  test("keeps non-English letters at the edges", () => {
    const accented = invoiceKey({ ...base, invoice_number: "\u00c9123" });
    expect(accented === invoiceKey({ ...base, invoice_number: "123" })).toBe(false);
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

describe("withSavedCheck", () => {
  const draft = { account_id: "acc-1", account_name: "", invoice_number: "INV-1", errors: [] };
  const saved = new Set([invoiceKey(draft)!]);

  test("flags a draft once the saved invoices arrive, only once", () => {
    const errors = withSavedCheck(draft, saved);
    expect(errors).toEqual([SAVED_DUPLICATE_ERROR]);
    expect(withSavedCheck({ ...draft, errors }, saved)).toEqual([SAVED_DUPLICATE_ERROR]);
  });

  test("keeps other errors and drops a stale saved-invoice one", () => {
    const errors = ["Amount is required.", SAVED_DUPLICATE_ERROR];
    expect(withSavedCheck({ ...draft, errors }, new Set())).toEqual(["Amount is required."]);
  });
});
