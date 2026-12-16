/**
 * Intuit OAuth 2.0 for QuickBooks Online: the consent URL, the code exchange,
 * refreshing an access token, and revoking a refresh token.
 *
 * Two things differ from Zoho. The client authenticates with HTTP Basic, not
 * form fields. And a refresh may hand back a new refresh token, which then
 * replaces the old one: the caller has to store it, or the next refresh fails.
 */
import { z } from "zod";

import {
  QUICKBOOKS_AUTHORIZE_URL,
  QUICKBOOKS_REVOKE_URL,
  QUICKBOOKS_TOKEN_URL,
} from "./environments";

/** Accounting only: customers, invoices, payments, accounts, preferences. */
export const QUICKBOOKS_SCOPES = ["com.intuit.quickbooks.accounting"] as const;

export type QuickBooksFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** An OAuth failure. `reauth_required` means the owner has to connect again. */
export class QuickBooksAuthError extends Error {
  /** Builds the error from a code we act on and a message for people. */
  constructor(
    readonly code: "reauth_required" | "exchange_failed" | "token_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "QuickBooksAuthError";
  }
}

/** The consent page the owner is sent to. */
export function authorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(QUICKBOOKS_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", QUICKBOOKS_SCOPES.join(" "));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

const tokenReplySchema = z.object({
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().int().positive().optional(),
  x_refresh_token_expires_in: z.coerce.number().int().positive().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export type QuickBooksTokens = {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  /** When Intuit stops accepting the refresh token; null if it didn't say. */
  refreshExpiresAt: Date | null;
};

/** The Basic auth header for our app's client id and secret. */
function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
}

/** Posts a form to the token endpoint and returns the parsed reply and status. */
async function postToken(
  fetchFn: QuickBooksFetch,
  auth: { clientId: string; clientSecret: string },
  form: Record<string, string>,
): Promise<{ status: number; reply: z.infer<typeof tokenReplySchema> }> {
  const res = await fetchFn(QUICKBOOKS_TOKEN_URL, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: basicAuth(auth.clientId, auth.clientSecret),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new QuickBooksAuthError(
      res.status >= 500 ? "token_unavailable" : "exchange_failed",
      `Intuit answered ${res.status} without JSON.`,
    );
  }
  const parsed = tokenReplySchema.safeParse(body);
  if (!parsed.success) {
    throw new QuickBooksAuthError("exchange_failed", "Intuit sent an unexpected token reply.");
  }
  return { status: res.status, reply: parsed.data };
}

/** Turns a successful reply into tokens; refuses one without both tokens. */
function toTokens(reply: z.infer<typeof tokenReplySchema>, now: Date): QuickBooksTokens | null {
  if (!reply.access_token || !reply.refresh_token) return null;
  return {
    accessToken: reply.access_token,
    refreshToken: reply.refresh_token,
    accessExpiresAt: new Date(now.getTime() + (reply.expires_in ?? 3600) * 1000),
    refreshExpiresAt: reply.x_refresh_token_expires_in
      ? new Date(now.getTime() + reply.x_refresh_token_expires_in * 1000)
      : null,
  };
}

/** Exchanges the one-time code from the redirect for tokens. */
export async function exchangeCode(
  fetchFn: QuickBooksFetch,
  input: { code: string; clientId: string; clientSecret: string; redirectUri: string },
  now: Date = new Date(),
): Promise<QuickBooksTokens> {
  const { status, reply } = await postToken(fetchFn, input, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  const tokens = status < 300 && !reply.error ? toTokens(reply, now) : null;
  if (!tokens) {
    throw new QuickBooksAuthError(
      "exchange_failed",
      `Intuit refused the authorisation code (${reply.error ?? status}).`,
    );
  }
  return tokens;
}

/**
 * Fresh tokens from the refresh token. The reply carries a refresh token too,
 * often a new one; the old one stops working once the new one is used, so the
 * caller stores both before doing anything else.
 */
export async function refreshTokens(
  fetchFn: QuickBooksFetch,
  input: { refreshToken: string; clientId: string; clientSecret: string },
  now: Date = new Date(),
): Promise<QuickBooksTokens> {
  const { status, reply } = await postToken(fetchFn, input, {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
  });
  if (reply.error || status >= 300) {
    // invalid_grant: revoked, expired, or the app was disconnected in QuickBooks.
    if (reply.error === "invalid_grant") {
      throw new QuickBooksAuthError("reauth_required", "QuickBooks needs to be connected again.");
    }
    // invalid_client and server errors are ours or Intuit's to fix; reconnecting
    // wouldn't help, so the stored grant is kept.
    throw new QuickBooksAuthError(
      "token_unavailable",
      `Intuit refused the token refresh (${reply.error ?? status}).`,
    );
  }
  const tokens = toTokens(reply, now);
  if (!tokens) throw new QuickBooksAuthError("token_unavailable", "Intuit sent no tokens.");
  return tokens;
}

/** How long a best-effort revoke may take before the disconnect goes on without it. */
const REVOKE_TIMEOUT_MS = 5000;

/** Revokes a refresh token at Intuit. Best effort: a failure is not an error. */
export async function revokeToken(
  fetchFn: QuickBooksFetch,
  input: { token: string; clientId: string; clientSecret: string },
): Promise<boolean> {
  try {
    const res = await fetchFn(QUICKBOOKS_REVOKE_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: basicAuth(input.clientId, input.clientSecret),
        "content-type": "application/json",
      },
      body: JSON.stringify({ token: input.token }),
      // Bounded, so a hung request can't hold up the local disconnect.
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
