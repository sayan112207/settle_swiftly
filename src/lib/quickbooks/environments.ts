/**
 * Intuit's two environments. A development app's keys only reach sandbox
 * companies; production keys reach real companies once Intuit has approved
 * the app. The OAuth endpoints are shared; the accounting API host is not.
 */
export const QUICKBOOKS_ENVIRONMENTS = ["sandbox", "production"] as const;
export type QuickBooksEnvironment = (typeof QUICKBOOKS_ENVIRONMENTS)[number];

/** Accounting API host for each environment. */
export const QUICKBOOKS_API_HOSTS: Record<QuickBooksEnvironment, string> = {
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
  production: "https://quickbooks.api.intuit.com",
};

/** The consent page, the same for both environments. */
export const QUICKBOOKS_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
/** Code exchange and refresh. */
export const QUICKBOOKS_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
/** Revoking a refresh token on disconnect. */
export const QUICKBOOKS_REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";

/** Narrows a string to an environment, or null. */
export function parseEnvironment(value: string | undefined): QuickBooksEnvironment | null {
  return (QUICKBOOKS_ENVIRONMENTS as readonly string[]).includes(value ?? "")
    ? (value as QuickBooksEnvironment)
    : null;
}
