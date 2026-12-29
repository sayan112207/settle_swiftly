/** Pure helpers for spotting duplicate invoice numbers in the Add entries screen. */

/** Lowercases, trims, and collapses whitespace in an account name so imported names can be matched against loaded accounts regardless of casing/spacing. */
export function normalizeAccount(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The key used to detect duplicate drafts: the account plus the invoice number
 * normalized for whitespace, punctuation, and case.
 *
 * A draft whose account does not exist yet keys on its normalized name rather
 * than an id. Two rows naming the same new customer with the same invoice
 * number are still duplicates, and catching that before the save means the
 * batch fails without having created accounts for it first.
 *
 * `null` when there is not enough to compare — an incomplete draft has its own
 * errors and must not collide with every other incomplete one.
 */
export function invoiceKey(input: {
  account_id: string;
  account_name: string;
  invoice_number: string;
}): string | null {
  const account = input.account_id || normalizeAccount(input.account_name);
  if (!account || !input.invoice_number.trim()) return null;
  return `${account}:${input.invoice_number
    .trim()
    .replace(/\s+/g, " ")
    // Same edge stripping as app.normalize_invoice_number: underscores go,
    // non-English letters and digits stay.
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "")
    .toUpperCase()}`;
}

export const SAVED_DUPLICATE_ERROR = "An invoice with this number already exists for this account.";

/**
 * A draft's errors with the saved-invoice check redone against `existing`, so a
 * draft added before the saved invoices loaded is flagged once they arrive.
 */
export function withSavedCheck(
  draft: Parameters<typeof invoiceKey>[0] & { errors: readonly string[] },
  existing: ReadonlySet<string>,
): string[] {
  const errors = draft.errors.filter((error) => error !== SAVED_DUPLICATE_ERROR);
  const key = invoiceKey(draft);
  if (key !== null && existing.has(key)) errors.push(SAVED_DUPLICATE_ERROR);
  return errors;
}
