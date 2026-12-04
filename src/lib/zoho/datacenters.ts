/**
 * Zoho's data centres. A Zoho account lives in exactly one, and both OAuth and
 * API calls must go to that one's hosts. The OAuth redirect says which
 * (`location`, `accounts-server`); we only ever call hosts from this table, so
 * a tampered redirect can't send a token or a secret anywhere else.
 */

export const ZOHO_DATA_CENTERS = {
  us: { accounts: "https://accounts.zoho.com", api: "https://www.zohoapis.com" },
  eu: { accounts: "https://accounts.zoho.eu", api: "https://www.zohoapis.eu" },
  in: { accounts: "https://accounts.zoho.in", api: "https://www.zohoapis.in" },
  au: { accounts: "https://accounts.zoho.com.au", api: "https://www.zohoapis.com.au" },
  jp: { accounts: "https://accounts.zoho.jp", api: "https://www.zohoapis.jp" },
  ca: { accounts: "https://accounts.zohocloud.ca", api: "https://www.zohoapis.ca" },
  sa: { accounts: "https://accounts.zoho.sa", api: "https://www.zohoapis.sa" },
  cn: { accounts: "https://accounts.zoho.com.cn", api: "https://www.zohoapis.com.cn" },
} as const;

export type ZohoDataCenter = keyof typeof ZOHO_DATA_CENTERS;

/** Where every authorisation starts; Zoho redirects to the user's own centre. */
export const ZOHO_AUTHORIZE_HOST = ZOHO_DATA_CENTERS.us.accounts;

/** True for one of the data-centre codes above. */
export function isZohoDataCenter(value: unknown): value is ZohoDataCenter {
  return typeof value === "string" && Object.hasOwn(ZOHO_DATA_CENTERS, value);
}

/**
 * The data centre an OAuth redirect points at. `location` must be a known
 * code, and `accounts-server`, when present, must be that code's host.
 * Anything else is refused rather than guessed.
 */
export function dataCenterFromRedirect(
  location: string | null,
  accountsServer: string | null,
): ZohoDataCenter | null {
  const code = (location ?? "us").toLowerCase();
  if (!isZohoDataCenter(code)) return null;
  if (
    accountsServer !== null &&
    accountsServer.replace(/\/+$/, "") !== ZOHO_DATA_CENTERS[code].accounts
  ) {
    return null;
  }
  return code;
}

/** The Books API root for a data centre, e.g. `https://www.zohoapis.in/books/v3`. */
export function booksApiBase(dc: ZohoDataCenter): string {
  return `${ZOHO_DATA_CENTERS[dc].api}/books/v3`;
}
