/**
 * A small Zoho Books API client that respects Zoho's limits.
 *
 * - Throttled: calls start at least `minIntervalMs` apart (Zoho allows about
 *   100 a minute per organisation; we stay well under).
 * - Budgeted: a pass makes at most `maxCalls` calls, and stops early when
 *   Zoho's daily-remaining header drops under `dailyReserve`, so a sync never
 *   eats the customer's whole daily allowance.
 * - Retries a 429 or 5xx a couple of times; refreshes the access token once
 *   on a 401.
 * - Zoho wraps every reply as `{code, message, ...}`; any `code` other than 0
 *   is an error, whatever the HTTP status.
 */

import type { ZohoFetch } from "./oauth";

/** Why a call failed. `budget` and `daily_limit` mean "stop for now". */
export type ZohoErrorKind =
  | "budget"
  | "daily_limit"
  | "rate_limited"
  | "unauthorized"
  | "not_found"
  | "rejected"
  | "server"
  | "network";

/** A failed Zoho call. `zohoCode` is Zoho's own error number when it sent one. */
export class ZohoApiError extends Error {
  /** Records the kind, HTTP status and Zoho's code. */
  constructor(
    readonly kind: ZohoErrorKind,
    message: string,
    readonly status: number | null = null,
    readonly zohoCode: number | null = null,
  ) {
    super(message);
    this.name = "ZohoApiError";
  }

  /** True when the request may have been carried out despite the error. */
  get mayHaveApplied(): boolean {
    return this.kind === "server" || this.kind === "network";
  }
}

export type ZohoClientOptions = {
  fetch: ZohoFetch;
  /** e.g. `https://www.zohoapis.in/books/v3` */
  apiBase: string;
  /** Added to every call except listing organisations. */
  organizationId?: string;
  /** Returns a usable access token; `force` refreshes even if cached. */
  getAccessToken: (force: boolean) => Promise<string>;
  minIntervalMs?: number;
  maxCalls?: number;
  dailyReserve?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

type Params = Record<string, string | number | undefined>;

/** Zoho's reply envelope. */
type Envelope = { code?: number; message?: string } & Record<string, unknown>;

const DEFAULT_MIN_INTERVAL_MS = 1000;
const DEFAULT_MAX_CALLS = 200;
const DEFAULT_DAILY_RESERVE = 200;
const MAX_RETRIES = 2;

/** Zoho's code for "this organisation has used its daily API allowance". */
const ZOHO_DAILY_LIMIT_CODE = 45;

export class ZohoClient {
  /** Calls made so far, for the run's record and the daily tally. */
  calls = 0;
  /** Zoho's last `X-Rate-Limit-Remaining`, when it sent one. */
  dailyRemaining: number | null = null;

  private lastCallAt = Number.NEGATIVE_INFINITY;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  /** Sets up a client for one connection and one pass. */
  constructor(private readonly options: ZohoClientOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => Date.now());
  }

  /** GET `path` and return the parsed envelope. */
  async get(path: string, params: Params = {}): Promise<Envelope> {
    return this.request("GET", path, params);
  }

  /** POST JSON to `path` and return the parsed envelope. */
  async post(path: string, body: unknown, params: Params = {}): Promise<Envelope> {
    return this.request("POST", path, params, body);
  }

  /**
   * Reads one page of a list. `key` is the array's name in the reply, e.g.
   * `invoices`. Zoho pages are 1-based and at most 200 long.
   */
  async page(
    path: string,
    key: string,
    params: Params,
    page: number,
  ): Promise<{ items: unknown[]; hasMore: boolean }> {
    const reply = await this.get(path, { ...params, page, per_page: 200 });
    const items = reply[key];
    const context = reply["page_context"] as { has_more_page?: unknown } | null | undefined;
    // A reply without the list or its paging is not an empty last page: reading
    // it as one would make every known record look deleted.
    if (!Array.isArray(items) || typeof context?.has_more_page !== "boolean") {
      throw new ZohoApiError("server", `Zoho sent an incomplete ${key} list.`);
    }
    return { items, hasMore: context.has_more_page };
  }

  /** One call, with throttling, budget checks, retries and a token refresh. */
  private async request(
    method: "GET" | "POST",
    path: string,
    params: Params,
    body?: unknown,
  ): Promise<Envelope> {
    let forceToken = false;
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      this.checkBudget();
      await this.throttle();

      const url = new URL(`${this.options.apiBase}${path}`);
      if (this.options.organizationId)
        url.searchParams.set("organization_id", this.options.organizationId);
      for (const [name, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(name, String(value));
      }

      const token = await this.options.getAccessToken(forceToken);
      let res: Response;
      try {
        this.calls += 1;
        res = await this.options.fetch(url.toString(), {
          method,
          headers: {
            authorization: `Zoho-oauthtoken ${token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw new ZohoApiError(
          "network",
          error instanceof Error ? error.message : "Network error.",
        );
      }

      const remaining = Number(res.headers.get("x-rate-limit-remaining"));
      if (res.headers.has("x-rate-limit-remaining") && Number.isFinite(remaining)) {
        this.dailyRemaining = remaining;
      }

      const envelope = await readEnvelope(res);
      if (envelope?.code === ZOHO_DAILY_LIMIT_CODE) {
        throw new ZohoApiError(
          "daily_limit",
          "Zoho's daily API limit for this organisation is used up.",
          res.status,
          45,
        );
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        forceToken = true;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt < MAX_RETRIES && method === "GET") {
          await this.sleep(retryDelayMs(res, attempt));
          continue;
        }
        const kind = res.status === 429 ? "rate_limited" : "server";
        throw new ZohoApiError(
          kind,
          envelope?.message ?? `Zoho answered ${res.status}.`,
          res.status,
          envelope?.code ?? null,
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new ZohoApiError(
          "unauthorized",
          envelope?.message ?? "Zoho refused the token.",
          res.status,
          envelope?.code ?? null,
        );
      }
      if (res.status === 404) {
        throw new ZohoApiError(
          "not_found",
          envelope?.message ?? "Not found in Zoho.",
          404,
          envelope?.code ?? null,
        );
      }
      if (!envelope) {
        throw new ZohoApiError("server", `Zoho answered ${res.status} without JSON.`, res.status);
      }
      if (envelope.code !== 0) {
        throw new ZohoApiError(
          "rejected",
          envelope.message ?? "Zoho refused the request.",
          res.status,
          envelope.code ?? null,
        );
      }
      return envelope;
    }
  }

  /** Refuses to start a call that would overrun this pass's or the day's budget. */
  private checkBudget(): void {
    if (this.calls >= (this.options.maxCalls ?? DEFAULT_MAX_CALLS)) {
      throw new ZohoApiError(
        "budget",
        "This pass's call budget is spent; the next pass continues.",
      );
    }
    if (
      this.dailyRemaining !== null &&
      this.dailyRemaining < (this.options.dailyReserve ?? DEFAULT_DAILY_RESERVE)
    ) {
      throw new ZohoApiError(
        "budget",
        `Only ${this.dailyRemaining} Zoho API calls left today; leaving them for the organisation's other apps.`,
      );
    }
  }

  /** Waits so calls start at least `minIntervalMs` apart. */
  private async throttle(): Promise<void> {
    const gap = this.options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    const wait = this.lastCallAt + gap - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastCallAt = this.now();
  }
}

/** Parses Zoho's JSON envelope, or null when the body isn't JSON. */
async function readEnvelope(res: Response): Promise<Envelope | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Envelope) : null;
  } catch {
    return null;
  }
}

/** Retry-After when Zoho sends it, else 5 s then 20 s. */
function retryDelayMs(res: Response, attempt: number): number {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.min(header, 60) * 1000;
  return attempt === 0 ? 5000 : 20000;
}
