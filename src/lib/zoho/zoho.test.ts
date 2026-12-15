import { describe, expect, test } from "bun:test";

import { zohoBatchSchema, type ZohoBatch } from "@/lib/zoho/batch";
import { ZohoApiError, ZohoClient } from "@/lib/zoho/client";
import { booksApiBase, dataCenterFromRedirect } from "@/lib/zoho/datacenters";
import {
  BANK_ACCOUNTS,
  CONTACTS_PAGE_1,
  CONTACTS_PAGE_2,
  DAILY_LIMIT,
  INVOICES_RECENT,
  INVOICES_UNPAID,
  ORGANIZATIONS,
  PAYMENT_CREATED,
  PAYMENT_SEARCH_HIT,
  PAYMENT_SEARCH_MISS,
  PAYMENT_TOO_LARGE,
} from "@/lib/zoho/fixtures";
import {
  mapBankAccounts,
  mapContacts,
  mapInvoices,
  mapOrganizations,
  money,
  parseZohoTime,
  toZohoTime,
} from "@/lib/zoho/map";
import { authorizeUrl, exchangeCode, refreshAccessToken, ZohoAuthError } from "@/lib/zoho/oauth";
import {
  previousFinancialYearStart,
  pullZoho,
  reconcileZoho,
  type ZohoCursors,
} from "@/lib/zoho/sync";
import { decryptToken, encryptToken } from "@/lib/zoho/tokens";
import { pushPayment } from "@/lib/zoho/writes";

type Call = {
  method: string;
  path: string;
  params: URLSearchParams;
  body: unknown;
  auth: string | null;
};
type Route = (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> };

/** A fake Zoho: answers each call from `route`, and records it. */
function fakeZoho(route: Route) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const call: Call = {
      method: init?.method ?? "GET",
      path: u.pathname.replace("/books/v3", ""),
      params: u.searchParams,
      body:
        typeof init?.body === "string" && init.body.startsWith("{")
          ? JSON.parse(init.body)
          : init?.body,
      auth: new Headers(init?.headers).get("authorization"),
    };
    calls.push(call);
    const reply = route(call);
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { calls, fetchFn };
}

/** A client with no real waiting. */
function clientFor(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  extra: Partial<ConstructorParameters<typeof ZohoClient>[0]> = {},
) {
  const tokens: boolean[] = [];
  const client = new ZohoClient({
    fetch: fetchFn,
    apiBase: booksApiBase("in"),
    organizationId: "60012345678",
    getAccessToken: async (force) => {
      tokens.push(force);
      return force ? "fresh-token" : "cached-token";
    },
    sleep: async () => {},
    ...extra,
  });
  return { client, tokens };
}

/** Collects a generator's batches, validating each like the service does. */
async function collect(gen: AsyncGenerator<ZohoBatch, unknown>): Promise<ZohoBatch[]> {
  const out: ZohoBatch[] = [];
  for await (const batch of gen) out.push(zohoBatchSchema.parse(batch));
  return out;
}

const FRESH: ZohoCursors = {
  contacts: { modified_since: null, backfill: null },
  invoices: { modified_since: null, backfill: null },
};

describe("data centres", () => {
  test("a redirect's location and accounts server must agree with our table", () => {
    expect(dataCenterFromRedirect("in", "https://accounts.zoho.in")).toBe("in");
    expect(dataCenterFromRedirect("eu", null)).toBe("eu");
    expect(dataCenterFromRedirect(null, null)).toBe("us");
    expect(dataCenterFromRedirect("in", "https://accounts.evil.example")).toBeNull();
    expect(dataCenterFromRedirect("xx", null)).toBeNull();
    expect(booksApiBase("ca")).toBe("https://www.zohoapis.ca/books/v3");
  });
});

describe("oauth", () => {
  test("the consent URL asks for offline access and our scopes only", () => {
    const url = new URL(
      authorizeUrl({ clientId: "1000.ABC", redirectUri: "https://app.example/cb", state: "s1" }),
    );
    expect(url.origin).toBe("https://accounts.zoho.com");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("scope")?.includes("ZohoBooks.fullaccess.all")).toBe(false);
    expect(url.searchParams.get("scope")?.includes("ZohoBooks.customerpayments.CREATE")).toBe(true);
  });

  test("the code goes to the user's own data centre", async () => {
    const seen: string[] = [];
    const fetchFn = async (url: string) => {
      seen.push(url);
      return new Response(
        JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }),
      );
    };
    const tokens = await exchangeCode(
      fetchFn,
      "in",
      { code: "c", clientId: "id", clientSecret: "sec", redirectUri: "u" },
      new Date(0),
    );
    expect(seen[0]).toBe("https://accounts.zoho.in/oauth/v2/token");
    expect(tokens.refreshToken).toBe("r");
    expect(tokens.expiresAt.getTime()).toBe(3600 * 1000);
  });

  test("errors that arrive as HTTP 200 are still errors", async () => {
    const reply = (body: unknown) => async () => new Response(JSON.stringify(body));
    const input = { refreshToken: "r", clientId: "id", clientSecret: "s" };
    const revoked = await refreshAccessToken(reply({ error: "invalid_code" }), "in", input).catch(
      (e: ZohoAuthError) => e.code,
    );
    expect(revoked).toBe("reauth_required");
    const limited = await refreshAccessToken(reply({ error: "Access Denied" }), "in", input).catch(
      (e: ZohoAuthError) => e.code,
    );
    expect(limited).toBe("token_rate_limited");
    const noRefresh = await exchangeCode(reply({ access_token: "a" }), "in", {
      code: "c",
      clientId: "i",
      clientSecret: "s",
      redirectUri: "u",
    }).catch((e: ZohoAuthError) => e.code);
    expect(noRefresh).toBe("no_refresh_token");
  });

  test("only an invalid grant asks for a reconnect", async () => {
    const reply = (body: unknown) => async () => new Response(JSON.stringify(body));
    const input = { refreshToken: "r", clientId: "id", clientSecret: "s" };
    const config = await refreshAccessToken(reply({ error: "invalid_client" }), "in", input).catch(
      (e: ZohoAuthError) => e.code,
    );
    expect(config).toBe("token_unavailable");
  });

  test("a failed HTTP status is a failure even with tokens in the body", async () => {
    const fetchFn = async () =>
      new Response(JSON.stringify({ access_token: "a", refresh_token: "r" }), { status: 503 });
    const code = await exchangeCode(fetchFn, "in", {
      code: "c",
      clientId: "i",
      clientSecret: "s",
      redirectUri: "u",
    }).catch((e: ZohoAuthError) => e.code);
    expect(code).toBe("exchange_failed");
  });
});

describe("token encryption", () => {
  const key = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i)));

  test("round-trips, and only for the org it was sealed for", async () => {
    const sealed = await encryptToken("1000.refresh.token", "org-a", key);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed.includes("refresh")).toBe(false);
    expect(await decryptToken(sealed, "org-a", key)).toBe("1000.refresh.token");
    const wrongOrg = await decryptToken(sealed, "org-b", key).then(
      () => "decrypted",
      () => "refused",
    );
    expect(wrongOrg).toBe("refused");
  });

  test("refuses a key that isn't 32 bytes", async () => {
    const message = await encryptToken("t", "org", btoa("short")).catch((e: Error) => e.message);
    expect(message).toBe("ZOHO_TOKEN_KEY must be 32 bytes, base64-encoded.");
  });
});

describe("mapping", () => {
  test("money and times", () => {
    expect(money(40.6)).toBe("40.60");
    expect(money("1,18,000.5")).toBe("118000.50");
    expect(money("x")).toBeNull();
    expect(parseZohoTime("2026-11-18T02:02:51+0530")?.toISOString()).toBe(
      "2026-11-17T20:32:51.000Z",
    );
    expect(parseZohoTime("2013-11-18T02:02:51-0800")?.toISOString()).toBe(
      "2013-11-18T10:02:51.000Z",
    );
    expect(parseZohoTime("yesterday")).toBeNull();
    expect(toZohoTime(new Date("2026-12-04T10:00:00Z"))).toBe("2026-12-04T10:00:00+0000");
  });

  test("contacts: customers only, mobile first, terms only when positive", () => {
    const one = mapContacts(CONTACTS_PAGE_1.contacts);
    expect(one.accounts).toEqual([
      {
        source_ref: "1001",
        name: "Bluepeak Media LLP",
        email: "ap@bluepeak.example",
        phone: "+91 98450 11111",
        contact_person: "Ritu Shah",
        term_days: 45,
      },
    ]);
    expect(one.ignored).toBe(1);
    expect(one.newest).toBe("2026-12-02T03:30:00.000Z");
    const two = mapContacts(CONTACTS_PAGE_2.contacts);
    expect(two.accounts[0]?.term_days).toBe(undefined);
    expect(two.accounts[0]?.phone).toBe("080 4100 2200");
  });

  test("invoices: settled = total − balance; drafts kept for the database to skip; bad rows dropped", () => {
    const unpaid = mapInvoices(INVOICES_UNPAID.invoices);
    expect(unpaid.invoices[0]?.settled).toBe("20000.00");
    expect(unpaid.invoices[1]?.settled).toBe("0.00");
    expect(unpaid.invoices[1]?.last_payment_date).toBe(undefined);

    const recent = mapInvoices(INVOICES_RECENT.invoices);
    expect(recent.invoices.map((i) => [i.source_ref, i.status, i.currency, i.settled])).toEqual([
      ["9003", "paid", "USD", "2400.00"],
      ["9004", "draft", "INR", "0.00"],
      ["9005", "void", "INR", "40.60"],
    ]);
    expect(recent.ignored).toBe(1);
    expect(recent.ids).toEqual(["9003", "9004", "9005", "9006"]);
  });

  test("organisations and active bank accounts", () => {
    expect(mapOrganizations(ORGANIZATIONS).map((o) => o.organization_id)).toEqual([
      "60012345678",
      "60012345679",
    ]);
    expect(mapBankAccounts(BANK_ACCOUNTS).map((a) => a.account_name)).toEqual([
      "HDFC Current",
      "Petty Cash",
    ]);
  });
});

describe("client", () => {
  test("adds the organisation and token, and keeps calls apart", async () => {
    const waits: number[] = [];
    let clock = 0;
    const { calls, fetchFn } = fakeZoho(() => ({
      body: { code: 0, message: "success", organizations: [] },
    }));
    const { client } = clientFor(fetchFn, {
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    await client.get("/organizations");
    await client.get("/organizations");
    expect(calls[0]?.params.get("organization_id")).toBe("60012345678");
    expect(calls[0]?.auth).toBe("Zoho-oauthtoken cached-token");
    expect(waits).toEqual([1000]);
    expect(client.calls).toBe(2);
  });

  test("a 401 refreshes the token once", async () => {
    let n = 0;
    const { fetchFn } = fakeZoho(() =>
      n++ === 0
        ? { status: 401, body: { code: 57, message: "Unauthorized" } }
        : { body: { code: 0 } },
    );
    const { client, tokens } = clientFor(fetchFn);
    await client.get("/invoices");
    expect(tokens).toEqual([false, true]);
  });

  test("a GET retries a 429; Zoho's daily limit stops at once", async () => {
    let n = 0;
    const { fetchFn } = fakeZoho(() =>
      n++ === 0 ? { status: 429, body: { code: 44, message: "slow down" } } : { body: { code: 0 } },
    );
    const { client } = clientFor(fetchFn);
    await client.get("/invoices");
    expect(client.calls).toBe(2);

    const daily = clientFor(fakeZoho(() => ({ status: 429, body: DAILY_LIMIT })).fetchFn).client;
    const kind = await daily.get("/invoices").catch((e: ZohoApiError) => e.kind);
    expect(kind).toBe("daily_limit");
  });

  test("stops before the pass budget or the day's reserve is spent", async () => {
    const { fetchFn } = fakeZoho(() => ({
      body: { code: 0 },
      headers: { "x-rate-limit-remaining": "150" },
    }));
    const { client } = clientFor(fetchFn, { maxCalls: 5 });
    await client.get("/invoices");
    const kind = await client.get("/invoices").catch((e: ZohoApiError) => e.kind);
    expect(kind).toBe("budget");

    const capped = clientFor(fakeZoho(() => ({ body: { code: 0 } })).fetchFn, {
      maxCalls: 1,
    }).client;
    await capped.get("/invoices");
    expect(await capped.get("/invoices").catch((e: ZohoApiError) => e.kind)).toBe("budget");
  });

  test("a non-zero code is an error whatever the HTTP status", async () => {
    const { client } = clientFor(
      fakeZoho(() => ({ status: 200, body: PAYMENT_TOO_LARGE })).fetchFn,
    );
    const error = await client.post("/customerpayments", {}).catch((e: ZohoApiError) => e);
    expect(
      error instanceof ZohoApiError && error.kind === "rejected" && error.zohoCode === 24016,
    ).toBe(true);
  });
});

describe("sync", () => {
  /** Serves the fixtures by path, filter and page. */
  const books: Route = (call) => {
    const page = call.params.get("page");
    if (call.path === "/contacts")
      return { body: page === "1" ? CONTACTS_PAGE_1 : CONTACTS_PAGE_2 };
    if (call.path === "/invoices") {
      return {
        body: call.params.get("filter_by") === "Status.Unpaid" ? INVOICES_UNPAID : INVOICES_RECENT,
      };
    }
    return { status: 404, body: { code: 1, message: "no route" } };
  };

  test("financial year", () => {
    expect(previousFinancialYearStart("2026-12-04")).toBe("2025-04-01");
    expect(previousFinancialYearStart("2027-02-10")).toBe("2025-04-01");
    expect(previousFinancialYearStart("2027-04-01")).toBe("2026-04-01");
  });

  test("first sync: every contact page, then unpaid, then recent invoices; cursors set at the end", async () => {
    const { calls, fetchFn } = fakeZoho(books);
    const { client } = clientFor(fetchFn);
    const startedAt = new Date("2026-12-04T05:00:00Z");
    const batches = await collect(
      pullZoho(client, { cursors: FRESH, today: "2026-12-04", startedAt }),
    );

    expect(
      calls.map((c) => `${c.path}?${c.params.get("filter_by")}&p=${c.params.get("page")}`),
    ).toEqual([
      "/contacts?Status.All&p=1",
      "/contacts?Status.All&p=2",
      "/invoices?Status.Unpaid&p=1",
      "/invoices?Status.All&p=1",
    ]);
    expect(calls[3]?.params.get("date_start")).toBe("2025-04-01");
    expect(batches[0]?.cursors?.contacts?.backfill?.page).toBe(2);
    const fiveBefore = new Date(startedAt.getTime() - 5 * 60 * 1000).toISOString();
    expect(batches[1]?.cursors?.contacts).toEqual({ modified_since: fiveBefore, backfill: null });
    expect(batches[2]?.cursors?.invoices?.backfill?.phase).toBe("recent");
    expect(batches[3]?.cursors?.invoices).toEqual({ modified_since: fiveBefore, backfill: null });
    expect(batches.flatMap((b) => b.invoices ?? []).length).toBe(5);
  });

  test("a first sync cut short resumes from the page it reached", async () => {
    const { calls, fetchFn } = fakeZoho(books);
    const { client } = clientFor(fetchFn, { maxCalls: 1 });
    const out: ZohoBatch[] = [];
    const error = await (async () => {
      for await (const b of pullZoho(client, {
        cursors: FRESH,
        today: "2026-12-04",
        startedAt: new Date(),
      }))
        out.push(b);
    })().catch((e: ZohoApiError) => e.kind);
    expect(error).toBe("budget");
    expect(out.length).toBe(1);
    const resume = out[0]?.cursors?.contacts?.backfill;
    expect(resume?.page).toBe(2);

    const again = clientFor(fetchFn).client;
    await collect(
      pullZoho(again, {
        cursors: { ...FRESH, contacts: { modified_since: null, backfill: resume ?? null } },
        today: "2026-12-04",
        startedAt: new Date(),
      }),
    );
    expect(calls[1]?.params.get("page")).toBe("2");
  });

  test("incremental: modified since the cursor; the next cursor is this pass's start less five minutes", async () => {
    const { calls, fetchFn } = fakeZoho((call) =>
      call.path === "/contacts" ? { body: CONTACTS_PAGE_2 } : { body: INVOICES_UNPAID },
    );
    const { client } = clientFor(fetchFn);
    const cursors: ZohoCursors = {
      contacts: { modified_since: "2026-12-03T00:00:00.000Z", backfill: null },
      invoices: { modified_since: "2026-11-01T00:00:00.000Z", backfill: null },
    };
    const startedAt = new Date("2026-12-04T05:00:00Z");
    const batches = await collect(pullZoho(client, { cursors, today: "2026-12-04", startedAt }));
    expect(calls[0]?.params.get("last_modified_time")).toBe("2026-12-03T00:00:00+0000");
    expect(calls[1]?.params.get("last_modified_time")).toBe("2026-11-01T00:00:00+0000");
    expect(calls.length).toBe(2);
    expect(batches[0]?.cursors?.contacts?.modified_since).toBe("2026-12-04T04:55:00.000Z");
    expect(batches[1]?.cursors?.invoices?.modified_since).toBe("2026-12-04T04:55:00.000Z");
  });

  test("reconcile voids only what Zoho no longer lists, and only after a full read", async () => {
    const { fetchFn } = fakeZoho(() => ({ body: INVOICES_RECENT }));
    const { client } = clientFor(fetchFn);
    const batches = await collect(reconcileZoho(client, { known: ["9003", "9005", "8888"] }));
    expect(batches.at(-1)?.voided).toEqual(["8888"]);

    const endless = fakeZoho(() => ({
      body: { ...INVOICES_RECENT, page_context: { has_more_page: true } },
    }));
    const partial = await collect(
      reconcileZoho(clientFor(endless.fetchFn).client, { known: ["8888"], maxPages: 2 }),
    );
    expect(partial.some((b) => b.voided !== undefined)).toBe(false);
  });
});

describe("write-back", () => {
  const write = (status: "queued" | "unknown" = "queued") => ({
    id: "w1",
    reference: "SS-ABCDEF123456",
    status,
    payload: {
      customer_id: "1002",
      invoice_id: "9002",
      amount: "40000.00",
      date: "2026-12-04",
      payment_mode: "banktransfer",
      description: "Recorded in Settle Swiftly. UTR 88123",
    },
  });

  test("posts the payment applied to its invoice, with our reference and deposit account", async () => {
    const { calls, fetchFn } = fakeZoho(() => ({ status: 201, body: PAYMENT_CREATED }));
    const outcome = await pushPayment(clientFor(fetchFn).client, write(), "460000000048001");
    expect(outcome).toEqual({ status: "confirmed", zohoPaymentId: "7700001" });
    expect(calls[0]?.body).toEqual({
      customer_id: "1002",
      payment_mode: "banktransfer",
      amount: 40000,
      date: "2026-12-04",
      reference_number: "SS-ABCDEF123456",
      description: "Recorded in Settle Swiftly. UTR 88123",
      invoices: [{ invoice_id: "9002", amount_applied: 40000 }],
      account_id: "460000000048001",
    });
  });

  test("Zoho's refusal fails the write with Zoho's words", async () => {
    const { fetchFn } = fakeZoho(() => ({ body: PAYMENT_TOO_LARGE }));
    const outcome = await pushPayment(clientFor(fetchFn).client, write(), null);
    expect(outcome).toEqual({ status: "failed", error: PAYMENT_TOO_LARGE.message });
  });

  test("a 5xx on the POST is looked up at once, never re-posted", async () => {
    const { calls, fetchFn } = fakeZoho(() => ({
      status: 502,
      body: { code: 1, message: "Bad gateway" },
    }));
    const outcome = await pushPayment(clientFor(fetchFn).client, write(), null);
    expect(outcome.status).toBe("unknown");
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET", "GET"]);

    const landed = fakeZoho((call) =>
      call.method === "POST"
        ? { status: 502, body: { code: 1, message: "Bad gateway" } }
        : { body: PAYMENT_SEARCH_HIT },
    );
    const found = await pushPayment(clientFor(landed.fetchFn).client, write(), null);
    expect(found).toEqual({ status: "confirmed", zohoPaymentId: "7700001" });
    expect(landed.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });

  test("an unknown write that landed is found by reference and not posted again", async () => {
    const { calls, fetchFn } = fakeZoho(() => ({ body: PAYMENT_SEARCH_HIT }));
    const outcome = await pushPayment(clientFor(fetchFn).client, write("unknown"), null);
    expect(outcome).toEqual({ status: "confirmed", zohoPaymentId: "7700001" });
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(calls[0]?.params.get("reference_number")).toBe("SS-ABCDEF123456");
  });

  test("an unknown write that didn't land is posted", async () => {
    const { calls, fetchFn } = fakeZoho((call) => ({
      body: call.method === "GET" ? PAYMENT_SEARCH_MISS : PAYMENT_CREATED,
    }));
    const outcome = await pushPayment(clientFor(fetchFn).client, write("unknown"), null);
    expect(outcome.status).toBe("confirmed");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  test("out of budget keeps it queued; a bad payload fails without calling Zoho", async () => {
    const { calls, fetchFn } = fakeZoho(() => ({ body: PAYMENT_CREATED }));
    const spent = clientFor(fetchFn, { maxCalls: 0 }).client;
    expect((await pushPayment(spent, write(), null)).status).toBe("queued");
    const bad = await pushPayment(
      clientFor(fetchFn).client,
      { ...write(), payload: { amount: "1" } },
      null,
    );
    expect(bad.status).toBe("failed");
    expect(calls.length).toBe(0);
  });
});
