/**
 * Server-only environment.
 *
 * Nothing here may carry a `VITE_` prefix — that prefix inlines a value into
 * the browser bundle, and the service-role key bypasses every row-level
 * security policy in the database.
 *
 * Read lazily rather than at module load: an eager throw would take down the
 * whole SSR render, including the marketing page, over a secret that only
 * server-side system jobs need. The failure still surfaces immediately, at the
 * first call that depends on it, with a message that names the variable.
 */

function readServerEnv(name: string): string | undefined {
  // `process` is absent on some edge runtimes; Nitro polyfills it for the
  // Cloudflare target, but guard rather than assume.
  if (typeof process === "undefined") return undefined;
  const value = process.env[name];
  return value !== undefined && value !== "" ? value : undefined;
}

function requireServerEnv(name: string): string {
  const value = readServerEnv(name);
  if (value === undefined) {
    throw new Error(
      `Missing required server environment variable ${name}. ` +
        `Set it in .env for local development (see .env.example), or in the ` +
        `host's encrypted secrets in production. Never prefix it with VITE_.`,
    );
  }
  return value;
}

/** Bypasses all RLS. Only for paths with no signed-in user, e.g. system jobs. */
export function getServiceRoleKey(): string {
  return requireServerEnv("SUPABASE_SERVICE_ROLE_KEY");
}

/**
 * The bearer token Supabase Cron presents to `/api/v1/internal/*`.
 *
 * The database's copy lives in Vault as `cron_secret`; this is the app's copy
 * of the same value. The two must match, so rotation updates both — see
 * README → Scheduled jobs.
 */
export function getCronSecret(): string {
  return requireServerEnv("CRON_SECRET");
}

/**
 * The AES-256 key that encrypts matter chats (message bodies and attachment
 * bytes), base64-encoded, 32 bytes. Generate with `openssl rand -base64 32`.
 *
 * Losing it makes every stored chat unreadable, and changing it without a
 * re-encryption pass does the same, so keep a copy somewhere safe outside
 * Cloudflare. See docs/legal-contract.md §9.
 */
export function getMatterEncryptionKey(): string {
  return requireServerEnv("MATTER_ENCRYPTION_KEY");
}

/**
 * SMTP2GO, which sends the chase reminders. Travels as the
 * `X-Smtp2go-Api-Key` header — never as the `api_key` body field the API also
 * accepts, because a body is what gets logged when a request is traced.
 */
export function getSmtp2goApiKey(): string {
  return requireServerEnv("SMTP2GO_API_KEY");
}

/**
 * SMTP2GO's API root, overridable because the service also serves regional
 * hosts. Not `requireServerEnv`: a default that works for most accounts is
 * better than a variable every deployment has to set identically.
 */
export function getSmtp2goApiBase(): string {
  return readServerEnv("SMTP2GO_API_BASE") ?? "https://api.smtp2go.com/v3";
}

/**
 * The address reminders are sent from. Must be a Verified Sender at the
 * provider, or every send is refused.
 *
 * One address for the whole deployment, with each org's name as the From
 * *name* — see `senderHeader`. Per-org sending addresses would mean every
 * customer verifying their own domain before they could chase anybody, which
 * is a setup wall in front of the product's first useful action.
 */
export function getReminderSenderEmail(): string {
  return requireServerEnv("SMTP2GO_SENDER_EMAIL");
}

/**
 * The Tally gateway Worker's base URL, `https://…` (workers/tally-gateway).
 * The app calls it over HTTPS; connectors are told the same host as `wss://`.
 */
export function getTallyGatewayUrl(): string {
  return requireServerEnv("TALLY_GATEWAY_URL").replace(/\/+$/, "");
}

/**
 * Shared between the app and the gateway Worker, in both directions. Set the
 * same value as the gateway's `APP_SECRET`. `openssl rand -hex 32`.
 */
export function getTallyGatewaySecret(): string {
  return requireServerEnv("TALLY_GATEWAY_SECRET");
}

/** The Zoho API console's client id for our server-based app (multi-DC enabled). */
export function getZohoClientId(): string {
  return requireServerEnv("ZOHO_CLIENT_ID");
}

/** The matching client secret. */
export function getZohoClientSecret(): string {
  return requireServerEnv("ZOHO_CLIENT_SECRET");
}

/**
 * Exactly as registered in the Zoho API console, e.g.
 * `https://settleswiftly.com/api/v1/integrations/zoho/callback`.
 */
export function getZohoRedirectUri(): string {
  return requireServerEnv("ZOHO_REDIRECT_URI");
}

/**
 * Encrypts Zoho tokens at rest: 32 random bytes, base64. `openssl rand -base64 32`.
 * Rotating it disconnects every org (their tokens can no longer be read).
 */
export function getZohoTokenKey(): string {
  return requireServerEnv("ZOHO_TOKEN_KEY");
}

/** The Intuit developer app's client id (Development keys for sandbox, Production keys otherwise). */
export function getQuickBooksClientId(): string {
  return requireServerEnv("QUICKBOOKS_CLIENT_ID");
}

/** The Intuit developer app's client secret, from the same set of keys as the id. */
export function getQuickBooksClientSecret(): string {
  return requireServerEnv("QUICKBOOKS_CLIENT_SECRET");
}

/**
 * Exactly as listed under the Intuit app's Redirect URIs, e.g.
 * `https://app.example.com/api/v1/integrations/quickbooks/callback`.
 */
export function getQuickBooksRedirectUri(): string {
  return requireServerEnv("QUICKBOOKS_REDIRECT_URI");
}

/**
 * Encrypts QuickBooks tokens at rest: 32 random bytes, base64. `openssl rand -base64 32`.
 * Rotating it disconnects every org (their tokens can no longer be read).
 */
export function getQuickBooksTokenKey(): string {
  return requireServerEnv("QUICKBOOKS_TOKEN_KEY");
}

/**
 * Which Intuit environment the keys above belong to: `sandbox` (the default)
 * or `production`. Development keys only reach sandbox companies.
 */
export function getQuickBooksEnvironment(): "sandbox" | "production" {
  const value = readServerEnv("QUICKBOOKS_ENVIRONMENT") ?? "sandbox";
  if (value !== "sandbox" && value !== "production") {
    throw new Error("QUICKBOOKS_ENVIRONMENT must be `sandbox` or `production`.");
  }
  return value;
}
