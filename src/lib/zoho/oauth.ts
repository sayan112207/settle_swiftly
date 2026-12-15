/**
 * Zoho OAuth 2.0 for a server-based client: the consent URL, the code
 * exchange, refreshing an access token, and revoking a refresh token.
 *
 * Zoho answers token errors with HTTP 200 and `{"error": "..."}`, so every
 * reply is checked for that field, not just its status.
 */
import { z } from "zod";

import { ZOHO_AUTHORIZE_HOST, ZOHO_DATA_CENTERS, type ZohoDataCenter } from "./datacenters";

/**
 * The least we need: read organisations, customers, invoices and payments;
 * create payments (write-back); list bank and cash accounts (deposit-to).
 */
export const ZOHO_SCOPES = [
  "ZohoBooks.settings.READ",
  "ZohoBooks.contacts.READ",
  "ZohoBooks.invoices.READ",
  "ZohoBooks.customerpayments.READ",
  "ZohoBooks.customerpayments.CREATE",
  "ZohoBooks.banking.READ",
] as const;

export type ZohoFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** An OAuth failure. `reauth_required` means the user has to connect again. */
export class ZohoAuthError extends Error {
  /** Builds the error from Zoho's error code and our message. */
  constructor(
    readonly code:
      | "reauth_required"
      | "token_rate_limited"
      | "exchange_failed"
      | "no_refresh_token"
      | "token_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "ZohoAuthError";
  }
}

/** The consent page the owner is sent to. */
export function authorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(`${ZOHO_AUTHORIZE_HOST}/oauth/v2/auth`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", ZOHO_SCOPES.join(","));
  url.searchParams.set("redirect_uri", input.redirectUri);
  // offline + consent: always issue a refresh token, even on a reconnect.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  return url.toString();
}

const tokenReplySchema = z.object({
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().int().positive().optional(),
  scope: z.string().optional(),
  error: z.string().optional(),
});

export type ZohoTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scope: string;
};

/** Posts a form to a token endpoint and returns the parsed reply. */
async function postToken(
  fetchFn: ZohoFetch,
  url: string,
  form: Record<string, string>,
): Promise<z.infer<typeof tokenReplySchema>> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ZohoAuthError(
      "exchange_failed",
      `Zoho accounts answered ${res.status} without JSON.`,
    );
  }
  const parsed = tokenReplySchema.safeParse(body);
  if (!parsed.success) {
    throw new ZohoAuthError("exchange_failed", "Zoho accounts sent an unexpected token reply.");
  }
  // A failed request is a failure even when its body looks like tokens. Zoho's
  // own refusals arrive as HTTP 200 with `error`, so keep that for callers.
  if (!res.ok && !parsed.data.error) {
    throw new ZohoAuthError("exchange_failed", `Zoho accounts answered ${res.status}.`);
  }
  return parsed.data;
}

/** Zoho's replies that mean the stored grant itself is no good. */
function isInvalidGrant(error: string): boolean {
  return /^(invalid_code|invalid_grant)$/i.test(error.trim());
}

/** Zoho's "too many token requests" reply, which still arrives as HTTP 200. */
function isTokenRateLimit(error: string): boolean {
  return /access denied|too many requests/i.test(error);
}

/** Exchanges the one-time code from the redirect for tokens. */
export async function exchangeCode(
  fetchFn: ZohoFetch,
  dc: ZohoDataCenter,
  input: { code: string; clientId: string; clientSecret: string; redirectUri: string },
  now: Date = new Date(),
): Promise<ZohoTokens> {
  const reply = await postToken(fetchFn, `${ZOHO_DATA_CENTERS[dc].accounts}/oauth/v2/token`, {
    grant_type: "authorization_code",
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
  });
  if (reply.error) {
    throw new ZohoAuthError(
      isTokenRateLimit(reply.error) ? "token_rate_limited" : "exchange_failed",
      `Zoho refused the authorisation code (${reply.error}).`,
    );
  }
  if (!reply.access_token) throw new ZohoAuthError("exchange_failed", "Zoho sent no access token.");
  if (!reply.refresh_token) {
    throw new ZohoAuthError(
      "no_refresh_token",
      "Zoho sent no refresh token. Connect again and allow offline access.",
    );
  }
  return {
    accessToken: reply.access_token,
    refreshToken: reply.refresh_token,
    expiresAt: new Date(now.getTime() + (reply.expires_in ?? 3600) * 1000),
    scope: reply.scope ?? ZOHO_SCOPES.join(","),
  };
}

/**
 * A fresh access token from the refresh token. Zoho allows about ten per
 * refresh token per ten minutes, so callers cache the result until it nears
 * expiry rather than refreshing per request.
 */
export async function refreshAccessToken(
  fetchFn: ZohoFetch,
  dc: ZohoDataCenter,
  input: { refreshToken: string; clientId: string; clientSecret: string },
  now: Date = new Date(),
): Promise<{ accessToken: string; expiresAt: Date }> {
  const reply = await postToken(fetchFn, `${ZOHO_DATA_CENTERS[dc].accounts}/oauth/v2/token`, {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    client_id: input.clientId,
    client_secret: input.clientSecret,
  });
  if (reply.error) {
    if (isTokenRateLimit(reply.error)) {
      throw new ZohoAuthError(
        "token_rate_limited",
        "Zoho is limiting token refreshes. Trying again shortly.",
      );
    }
    // invalid_code: the refresh token was revoked, or the user removed our app.
    if (isInvalidGrant(reply.error)) {
      throw new ZohoAuthError("reauth_required", "Zoho Books needs to be connected again.");
    }
    // invalid_client and the like are our app's settings, which reconnecting
    // does not fix; keep the stored grant and report it as it is.
    throw new ZohoAuthError(
      "token_unavailable",
      `Zoho refused the token refresh (${reply.error}).`,
    );
  }
  if (!reply.access_token) {
    throw new ZohoAuthError("token_unavailable", "Zoho sent no access token.");
  }
  return {
    accessToken: reply.access_token,
    expiresAt: new Date(now.getTime() + (reply.expires_in ?? 3600) * 1000),
  };
}

/** How long a best-effort revoke may take before the disconnect goes on without it. */
const REVOKE_TIMEOUT_MS = 5000;

/** Revokes a refresh token at Zoho. Best effort: a failure is not an error. */
export async function revokeToken(
  fetchFn: ZohoFetch,
  dc: ZohoDataCenter,
  token: string,
): Promise<boolean> {
  try {
    const url = new URL(`${ZOHO_DATA_CENTERS[dc].accounts}/oauth/v2/token/revoke`);
    url.searchParams.set("token", token);
    // Bounded, so a hung request can't hold up the local disconnect.
    const res = await fetchFn(url.toString(), {
      method: "POST",
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
