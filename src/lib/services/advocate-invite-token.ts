/**
 * Advocate invite tokens. Shared by the internal API and
 * `scripts/invite-advocate.ts`; no server-only imports, so both can use it.
 *
 * The link carries the token; the database keeps only its SHA-256 hash,
 * computed the same way as `app.advocate_invite_hash` in
 * `supabase/migrations/20261221140000_advocate_invites.sql`.
 */

/** How long a new invite link works. */
export const INVITE_VALID_DAYS = 7;

/** 32 random bytes, base64url: 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A fresh, unguessable token for one invite. */
export function generateInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * localStorage key for an invite carried through password recovery. The reset
 * link only works in the browser that asked for it (PKCE), so storage there is
 * enough to get the advocate back to their invite afterwards.
 */
export const RESET_INVITE_KEY = "ss_reset_invite";

/** Whether a path segment can be a token at all; anything else is "not found". */
export function isInviteToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/** Lower-case hex SHA-256 of the token, as stored in `advocate_invites.token_hash`. */
export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The link to share: `{origin}/invite/{token}`. */
export function inviteUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}/invite/${token}`;
}
