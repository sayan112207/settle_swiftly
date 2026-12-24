/**
 * A small QuickBooks Online accounting API client that respects Intuit's
 * limits.
 *
 * - Throttled: calls start at least `minIntervalMs` apart. Intuit allows 500
 *   a minute per company; we stay far under, since the customer's other apps
 *   share that allowance.
 * - Budgeted: a pass makes at most `maxCalls` calls; the next pass continues.
 * - Retries a 429 or 5xx on reads; refreshes the access token once on a 401.
 *   A POST is never retried here: the write-back looks it up instead.
 * - Intuit reports errors as `{"Fault": {"Error": [...]}}`, sometimes with
 *   HTTP 200, so every reply is checked for a Fault.
 */

import type { QuickBooksFetch } from "./oauth";

/** Why a call failed. `budget` means "stop for now". */
export type QuickBooksErrorKind =
  "budget" | "rate_limited" | "unauthorized" | "not_found" | "rejected" | "server" | "network";

/** A failed call. `intuitCode` is Intuit's error code; `tid` is its trace id for support. */
export class QuickBooksApiError extends Error {
  /** Records the kind, HTTP status, Intuit's code and its trace id. */
  constructor(
    readonly kind: QuickBooksErrorKind,
    message: string,
    readonly status: number | null = null,
    readonly intuitCode: string | null = null,
    readonly tid: string | null = null,
  ) {
    super(message);
    this.name = "QuickBooksApiError";
  }

  /** True when the request may have been carried out despite the error. */
  get mayHaveApplied(): boolean {
    return this.kind === "server" || this.kind === "network";
  }
}

export type QuickBooksClientOptions = {
  fetch: QuickBooksFetch;
  /** e.g. `https://sandbox-quickbooks.api.intuit.com` */
  apiHost: string;
  realmId: string;
  /** Returns a usable access token; `force` refreshes even if cached. */
  getAccessToken: (force: boolean) => Promise<string>;
  minIntervalMs?: number;
  maxCalls?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

type Params = Record<string, string | number | undefined>;
type Reply = Record<string, unknown>;

/** Intuit's minor version pins the shape of replies. */
export const QUICKBOOKS_MINOR_VERSION = 75;
/** Rows per query page; Intuit allows up to 1000. */
export const QUICKBOOKS_PAGE_SIZE = 500;

const DEFAULT_MIN_INTERVAL_MS = 250;
const DEFAULT_MAX_CALLS = 300;
const MAX_RETRIES = 2;

export class QuickBooksClient {
  /** Calls made so far, for the run's record and the daily tally. */
  calls = 0;

  private lastCallAt = Number.NEGATIVE_INFINITY;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  /** Sets up a client for one connection and one pass. */
  constructor(private readonly options: QuickBooksClientOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => Date.now());
  }

  /** GET `/v3/company/<realm>/<path>`. */
  async get(path: string, params: Params = {}): Promise<Reply> {
    return this.request("GET", path, params);
  }

  /** POST JSON to `/v3/company/<realm>/<path>`. */
  async post(path: string, body: unknown, params: Params = {}): Promise<Reply> {
    return this.request("POST", path, params, body);
  }

  /**
   * Runs a query and returns the rows of `entity`. Intuit leaves the entity's
   * key out of an empty result, so a missing key with a QueryResponse present
   * is an empty page; a reply with no QueryResponse is an error.
   */
  async query(statement: string, entity: string): Promise<unknown[]> {
    const reply = await this.get("query", { query: statement });
    const response = reply["QueryResponse"];
    if (!response || typeof response !== "object") {
      throw new QuickBooksApiError("server", `QuickBooks sent no result for the ${entity} query.`);
    }
    const rows = (response as Reply)[entity];
    if (rows === undefined) return [];
    if (!Array.isArray(rows)) {
      throw new QuickBooksApiError("server", `QuickBooks sent an unexpected ${entity} result.`);
    }
    return rows;
  }

  /**
   * One page of a query. `statement` has no paging; `page` is 1-based. A page
   * shorter than the page size is the last.
   */
  async page(
    statement: string,
    entity: string,
    page: number,
  ): Promise<{ items: unknown[]; hasMore: boolean }> {
    const start = (page - 1) * QUICKBOOKS_PAGE_SIZE + 1;
    const items = await this.query(
      `${statement} STARTPOSITION ${start} MAXRESULTS ${QUICKBOOKS_PAGE_SIZE}`,
      entity,
    );
    return { items, hasMore: items.length === QUICKBOOKS_PAGE_SIZE };
  }

  /** One call, with throttling, the budget check, retries and a token refresh. */
  private async request(
    method: "GET" | "POST",
    path: string,
    params: Params,
    body?: unknown,
  ): Promise<Reply> {
    let forceToken = false;
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      this.checkBudget();
      await this.throttle();

      const url = new URL(
        `${this.options.apiHost}/v3/company/${encodeURIComponent(this.options.realmId)}/${path}`,
      );
      url.searchParams.set("minorversion", String(QUICKBOOKS_MINOR_VERSION));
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
            accept: "application/json",
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw new QuickBooksApiError(
          "network",
          error instanceof Error ? error.message : "Network error.",
        );
      }

      const tid = res.headers.get("intuit_tid");
      const reply = await readJson(res);
      const fault = readFault(reply);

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
        throw new QuickBooksApiError(
          res.status === 429 ? "rate_limited" : "server",
          fault?.message ?? `QuickBooks answered ${res.status}.`,
          res.status,
          fault?.code ?? null,
          tid,
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new QuickBooksApiError(
          "unauthorized",
          fault?.message ?? "QuickBooks refused the token.",
          res.status,
          fault?.code ?? null,
          tid,
        );
      }
      if (res.status === 404) {
        throw new QuickBooksApiError("not_found", "Not found in QuickBooks.", 404, null, tid);
      }
      if (fault || res.status >= 400) {
        throw new QuickBooksApiError(
          "rejected",
          fault?.message ?? `QuickBooks answered ${res.status}.`,
          res.status,
          fault?.code ?? null,
          tid,
        );
      }
      if (!reply) {
        throw new QuickBooksApiError(
          "server",
          `QuickBooks answered ${res.status} without JSON.`,
          res.status,
          null,
          tid,
        );
      }
      return reply;
    }
  }

  /** Refuses to start a call past this pass's budget. */
  private checkBudget(): void {
    if (this.calls >= (this.options.maxCalls ?? DEFAULT_MAX_CALLS)) {
      throw new QuickBooksApiError(
        "budget",
        "This pass's call budget is spent; the next pass continues.",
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

/** Parses a JSON object reply, or null when the body isn't one. */
async function readJson(res: Response): Promise<Reply | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Reply) : null;
  } catch {
    return null;
  }
}

/** The first error of an Intuit Fault, if the reply is one. */
function readFault(reply: Reply | null): { message: string; code: string | null } | null {
  const fault = reply?.["Fault"] ?? reply?.["fault"];
  if (!fault || typeof fault !== "object") return null;
  const errors = (fault as Reply)["Error"] ?? (fault as Reply)["error"];
  const first = Array.isArray(errors) ? (errors[0] as Reply | undefined) : undefined;
  const message = [first?.["Message"], first?.["Detail"]]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(": ");
  const code = first?.["code"];
  return {
    message: message || "QuickBooks refused the request.",
    code: typeof code === "string" ? code : null,
  };
}

/** Retry-After when Intuit sends it, else 5 s then 20 s. */
function retryDelayMs(res: Response, attempt: number): number {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.min(header, 60) * 1000;
  return attempt === 0 ? 5000 : 20000;
}

/** Quotes a value for a QuickBooks query: single quotes, inner ones escaped. */
export function quoteQuery(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
