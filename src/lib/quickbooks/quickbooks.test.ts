import { describe, expect, test } from "bun:test";

import { quickBooksBatchSchema, type QuickBooksBatch } from "@/lib/quickbooks/batch";
import { QuickBooksApiError, QuickBooksClient, quoteQuery } from "@/lib/quickbooks/client";
import { parseEnvironment, QUICKBOOKS_API_HOSTS } from "@/lib/quickbooks/environments";
import {
  ACCOUNTS,
  COMPANY_INFO,
  CUSTOMERS,
  INVOICES,
  PAYMENT_CREATED,
  PAYMENT_METHODS,
  PAYMENTS,
  PREFERENCES,
  queryReply,
  TERMS,
  VALIDATION_FAULT,
} from "@/lib/quickbooks/fixtures";
import {
  mapCompany,
  mapCustomers,
  mapDepositAccounts,
  mapInvoices,
  mapPaymentDates,
  mapPaymentMethods,
  mapTerms,
  money,
  toQuickBooksTime,
} from "@/lib/quickbooks/map";
import {
  authorizeUrl,
  exchangeCode,
  QuickBooksAuthError,
  refreshTokens,
} from "@/lib/quickbooks/oauth";
import {
  incrementalStatement,
  previousYearStart,
  pullQuickBooks,
  reconcileQuickBooks,
  type QuickBooksCursors,
} from "@/lib/quickbooks/sync";
import { decryptToken, encryptToken } from "@/lib/quickbooks/tokens";
import { pushPayment } from "@/lib/quickbooks/writes";

type Call = {
  method: string;
  path: string;
  query: string | null;
  params: URLSearchParams;
  body: unknown;
  auth: string | null;
};
type Route = (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> };

const REALM = "9130350000000000";

/** A fake QuickBooks: answers each call from `route`, and records it. */
function fakeQuickBooks(route: Route) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const call: Call = {
      method: init?.method ?? "GET",
      path: u.pathname.replace(`/v3/company/${REALM}/`, ""),
      query: u.searchParams.get("query"),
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
  extra: Partial<ConstructorParameters<typeof QuickBooksClient>[0]> = {},
) {
  const tokens: boolean[] = [];
  const client = new QuickBooksClient({
    fetch: fetchFn,
    apiHost: QUICKBOOKS_API_HOSTS.sandbox,
    realmId: REALM,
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
async function collect(gen: AsyncGenerator<QuickBooksBatch, unknown>): Promise<QuickBooksBatch[]> {
  const out: QuickBooksBatch[] = [];
  for await (const batch of gen) out.push(quickBooksBatchSchema.parse(batch));
  return out;
}

/** A token endpoint reply. */
function tokenResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const FRESH: QuickBooksCursors = {
  customers: { modified_since: null, backfill: null },
  invoices: { modified_since: null, backfill: null },
  payments: { modified_since: null, backfill: null },
};

describe("environments", () => {
  test("only sandbox and production are accepted", () => {
    expect(parseEnvironment("sandbox")).toBe("sandbox");
    expect(parseEnvironment("production")).toBe("production");
    expect(parseEnvironment("prod")).toBeNull();
    expect(parseEnvironment(undefined)).toBeNull();
  });
});

describe("oauth", () => {
  test("the consent URL asks for the accounting scope only", () => {
    const url = new URL(
      authorizeUrl({ clientId: "ABC", redirectUri: "https://app.example/cb", state: "s1" }),
    );
    expect(url.origin + url.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(url.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("s1");
  });

  test("a code exchange uses Basic auth and keeps both expiries", async () => {
    let seen: { auth: string | null; body: string } | null = null;
    const now = new Date("2026-12-05T10:00:00Z");
    const tokens = await exchangeCode(
      async (_url, init) => {
        seen = {
          auth: new Headers(init?.headers).get("authorization"),
          body: String(init?.body),
        };
        return tokenResponse({
          access_token: "a1",
          refresh_token: "r1",
          expires_in: 3600,
          x_refresh_token_expires_in: 8726400,
        });
      },
      { code: "c1", clientId: "id", clientSecret: "secret", redirectUri: "https://app/cb" },
      now,
    );
    expect(seen!.auth).toBe(`Basic ${btoa("id:secret")}`);
    expect(new URLSearchParams(seen!.body).get("grant_type")).toBe("authorization_code");
    expect(tokens.accessExpiresAt.toISOString()).toBe("2026-12-05T11:00:00.000Z");
    expect(tokens.refreshExpiresAt?.toISOString()).toBe("2027-03-16T10:00:00.000Z");
  });

  test("invalid_grant on refresh means reconnect; other errors keep the grant", async () => {
    const input = { refreshToken: "r1", clientId: "id", clientSecret: "secret" };
    const revoked = await refreshTokens(
      async () => tokenResponse({ error: "invalid_grant" }, 400),
      input,
    ).catch((e: QuickBooksAuthError) => e.code);
    expect(revoked).toBe("reauth_required");
    const outage = await refreshTokens(async () => tokenResponse({}, 503), input).catch(
      (e: QuickBooksAuthError) => e.code,
    );
    expect(outage).toBe("token_unavailable");
  });

  test("a refresh hands back the new refresh token", async () => {
    const tokens = await refreshTokens(
      async () => tokenResponse({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }),
      { refreshToken: "r1", clientId: "id", clientSecret: "secret" },
    );
    expect(tokens.refreshToken).toBe("r2");
    expect(tokens.refreshExpiresAt).toBeNull();
  });
});

describe("tokens", () => {
  test("sealed tokens open only for the same workspace", async () => {
    const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const sealed = await encryptToken("AB11.refresh.token", "org-a", key);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed.includes("refresh")).toBe(false);
    expect(await decryptToken(sealed, "org-a", key)).toBe("AB11.refresh.token");
    const wrongOrg = await decryptToken(sealed, "org-b", key).then(
      () => "decrypted",
      () => "refused",
    );
    expect(wrongOrg).toBe("refused");
  });

  test("a short key is refused", async () => {
    const message = await encryptToken("t", "org", btoa("short")).catch((e: Error) => e.message);
    expect(message).toBe("QUICKBOOKS_TOKEN_KEY must be 32 bytes, base64-encoded.");
  });
});

describe("client", () => {
  test("queries go to the realm with the minor version and a bearer token", async () => {
    const qb = fakeQuickBooks(() => ({ body: queryReply("Term", TERMS) }));
    const { client } = clientFor(qb.fetchFn);
    const rows = await client.query("SELECT * FROM Term", "Term");
    expect(rows).toHaveLength(3);
    expect(qb.calls[0]?.path).toBe("query");
    expect(qb.calls[0]?.params.get("minorversion")).toBe("75");
    expect(qb.calls[0]?.auth).toBe("Bearer cached-token");
  });

  test("an empty result has no entity key and is an empty page", async () => {
    const qb = fakeQuickBooks(() => ({ body: queryReply("Invoice", []) }));
    const { client } = clientFor(qb.fetchFn);
    const page = await client.page("SELECT * FROM Invoice", "Invoice", 3);
    expect(page).toEqual({ items: [], hasMore: false });
    expect(qb.calls[0]?.query).toBe("SELECT * FROM Invoice STARTPOSITION 1001 MAXRESULTS 500");
  });

  test("a 401 refreshes the token once, then gives up", async () => {
    const qb = fakeQuickBooks((call) =>
      call.auth === "Bearer fresh-token"
        ? { body: queryReply("Term", []) }
        : { status: 401, body: {} },
    );
    const { client, tokens } = clientFor(qb.fetchFn);
    await client.query("SELECT * FROM Term", "Term");
    expect(tokens).toEqual([false, true]);

    const always401 = fakeQuickBooks(() => ({ status: 401, body: {} }));
    const second = clientFor(always401.fetchFn);
    const kind = await second.client
      .query("SELECT * FROM Term", "Term")
      .catch((e: QuickBooksApiError) => e.kind);
    expect(kind).toBe("unauthorized");
  });

  test("a Fault, even with status 200, is a rejection with Intuit's code and trace", async () => {
    const qb = fakeQuickBooks(() => ({
      body: VALIDATION_FAULT,
      headers: { intuit_tid: "1-abc" },
    }));
    const { client } = clientFor(qb.fetchFn);
    const error = await client.post("payment", {}).catch((e: QuickBooksApiError) => e);
    expect(error).toBeInstanceOf(QuickBooksApiError);
    expect((error as QuickBooksApiError).kind).toBe("rejected");
    expect((error as QuickBooksApiError).message).toContain("exceeds the open balance");
  });

  test("429 on a read is retried; on a write it is not", async () => {
    let n = 0;
    const qb = fakeQuickBooks(() =>
      (n += 1) === 1 ? { status: 429, body: {} } : { body: queryReply("Term", []) },
    );
    const { client } = clientFor(qb.fetchFn);
    await client.query("SELECT * FROM Term", "Term");
    expect(qb.calls).toHaveLength(2);

    const writes = fakeQuickBooks(() => ({ status: 429, body: {} }));
    const second = clientFor(writes.fetchFn);
    const kind = await second.client.post("payment", {}).catch((e: QuickBooksApiError) => e.kind);
    expect(kind).toBe("rate_limited");
    expect(writes.calls).toHaveLength(1);
  });

  test("the call budget stops the pass before the call is made", async () => {
    const qb = fakeQuickBooks(() => ({ body: queryReply("Term", []) }));
    const { client } = clientFor(qb.fetchFn, { maxCalls: 1 });
    await client.query("SELECT * FROM Term", "Term");
    const kind = await client
      .query("SELECT * FROM Term", "Term")
      .catch((e: QuickBooksApiError) => e.kind);
    expect(kind).toBe("budget");
    expect(qb.calls).toHaveLength(1);
  });

  test("quoted values escape quotes", () => {
    expect(quoteQuery("O'Brien")).toBe("'O\\'Brien'");
  });
});

describe("mapping", () => {
  test("money and query times", () => {
    expect(money("1,180.5")).toBe("1180.50");
    expect(money(590)).toBe("590.00");
    expect(money("n/a")).toBeNull();
    expect(toQuickBooksTime(new Date("2026-11-18T10:02:51.123Z"))).toBe(
      "2026-11-18T10:02:51+00:00",
    );
  });

  test("company: name, home currency and multicurrency", () => {
    expect(mapCompany(COMPANY_INFO, PREFERENCES)).toEqual({
      name: "Harbor Freight Co",
      currency: "USD",
      multicurrency: false,
    });
    expect(mapCompany(COMPANY_INFO, {})).toBeNull();
  });

  test("customers: jobs get their full name, inactive ones are skipped, terms resolve", () => {
    const terms = mapTerms(TERMS);
    expect(terms.get("4")).toBe(45);
    expect(terms.has("1")).toBe(false); // Due on receipt: no positive term
    const page = mapCustomers(CUSTOMERS, terms);
    expect(page.accounts.map((a) => a.name)).toEqual([
      "Bluepeak Media LLC",
      "Bluepeak Media LLC:Spring launch",
    ]);
    expect(page.accounts[0]).toMatchObject({
      source_ref: "58",
      email: "ap@bluepeak.example",
      contact_person: "Ritu Shah",
      term_days: 45,
    });
    expect(page.accounts[1]?.phone).toBe("(415) 555-0177");
    expect(page.ignored).toBe(1);
    expect(page.unknownTerms).toEqual([]);
    expect(mapCustomers(CUSTOMERS, new Map()).unknownTerms).toEqual(["4"]);
  });

  test("invoices: settled is total minus balance; a zero total is void", () => {
    const page = mapInvoices(INVOICES, "USD");
    const [open, voided, unnumbered] = page.invoices;
    expect(open).toMatchObject({
      source_ref: "130",
      invoice_number: "1037",
      amount: "590.00",
      settled: "200.00",
      currency: "USD",
      status: "open",
    });
    expect(voided).toMatchObject({ source_ref: "132", status: "void", amount: "0.00" });
    expect(unnumbered).toMatchObject({ invoice_number: "QB-133", due_date: "2026-11-12" });
    expect(page.ignored).toBe(2);
    // The bad row still counts as present; the one with no id makes the read incomplete.
    expect(page.ids).toEqual(["130", "132", "133", "134"]);
    expect(page.unidentified).toBe(1);
    for (const invoice of page.invoices) quickBooksBatchSchema.parse({ invoices: [invoice] });
  });

  test("payments: the newest date per invoice, credit memos ignored", () => {
    const page = mapPaymentDates(PAYMENTS);
    expect(page.dates).toEqual([{ invoice_ref: "130", paid_on: "2026-12-03" }]);
  });

  test("deposit accounts: active bank or undeposited funds, home currency only", () => {
    expect(mapDepositAccounts(ACCOUNTS, "USD").map((a) => a.id)).toEqual(["35", "4"]);
    expect(mapPaymentMethods(PAYMENT_METHODS).map((m) => m.name)).toEqual(["Cash", "Check"]);
  });
});

describe("sync", () => {
  test("the backfill and incremental statements", () => {
    expect(previousYearStart("2026-12-05")).toBe("2025-01-01");
    expect(incrementalStatement("invoices", "2026-12-01T00:00:00.000Z")).toBe(
      "SELECT * FROM Invoice WHERE MetaData.LastUpdatedTime >= '2026-12-01T00:00:00+00:00' ORDERBY Id",
    );
  });

  test("a first pass walks every backfill phase and ends with incremental cursors", async () => {
    const qb = fakeQuickBooks((call) => {
      const q = call.query ?? "";
      if (q.startsWith("SELECT * FROM Customer"))
        return { body: queryReply("Customer", CUSTOMERS) };
      if (q.startsWith("SELECT * FROM Term")) return { body: queryReply("Term", TERMS) };
      if (q.includes("Balance > '0'")) return { body: queryReply("Invoice", INVOICES.slice(0, 1)) };
      if (q.startsWith("SELECT * FROM Invoice")) return { body: queryReply("Invoice", INVOICES) };
      if (q.startsWith("SELECT * FROM Payment")) return { body: queryReply("Payment", PAYMENTS) };
      throw new Error(`unexpected query ${q}`);
    });
    const { client } = clientFor(qb.fetchFn);
    const startedAt = new Date("2026-12-05T10:00:00Z");
    const batches = await collect(
      pullQuickBooks(client, {
        cursors: FRESH,
        today: "2026-12-05",
        startedAt,
        homeCurrency: "USD",
      }),
    );
    // customers, invoices (unpaid then recent), payments
    expect(batches).toHaveLength(4);
    expect(qb.calls.map((c) => c.query?.split(" WHERE")[0]?.split(" ORDERBY")[0])).toEqual([
      "SELECT * FROM Customer",
      "SELECT * FROM Term MAXRESULTS 1000",
      "SELECT * FROM Invoice",
      "SELECT * FROM Invoice",
      "SELECT * FROM Payment",
    ]);
    expect(batches[0]?.accounts?.[0]?.term_days).toBe(45);
    expect(batches[1]?.cursors?.invoices?.backfill?.phase).toBe("recent");
    expect(qb.calls[3]?.query).toContain("TxnDate >= '2025-01-01'");
    expect(batches[3]?.cursors?.payments).toEqual({
      modified_since: "2026-12-05T09:55:00.000Z",
      backfill: null,
    });
  });

  test("a later pass reads only what changed since the cursor", async () => {
    const qb = fakeQuickBooks((call) => {
      const entity = (call.query ?? "").split(" ")[3] ?? "";
      return { body: queryReply(entity, []) };
    });
    const { client } = clientFor(qb.fetchFn);
    const since = "2026-12-04T10:00:00.000Z";
    const cursors: QuickBooksCursors = {
      customers: { modified_since: since, backfill: null },
      invoices: { modified_since: since, backfill: null },
      payments: { modified_since: since, backfill: null },
    };
    const batches = await collect(
      pullQuickBooks(client, {
        cursors,
        today: "2026-12-05",
        startedAt: new Date("2026-12-05T10:00:00Z"),
        homeCurrency: "USD",
      }),
    );
    expect(
      qb.calls.every((c) => c.query?.includes("LastUpdatedTime >= '2026-12-04T10:00:00")),
    ).toBe(true);
    expect(batches.map((b) => b.cursors)).toEqual([
      { customers: { modified_since: "2026-12-05T09:55:00.000Z" } },
      { invoices: { modified_since: "2026-12-05T09:55:00.000Z" } },
      { payments: { modified_since: "2026-12-05T09:55:00.000Z" } },
    ]);
  });

  test("reconcile voids only what a complete read no longer lists", async () => {
    const good = INVOICES.slice(0, 4);
    const qb = fakeQuickBooks(() => ({ body: queryReply("Invoice", good) }));
    const { client } = clientFor(qb.fetchFn);
    const batches = await collect(
      reconcileQuickBooks(client, { known: ["130", "131", "133"], homeCurrency: "USD" }),
    );
    expect(batches.at(-1)).toEqual({ voided: ["131"] });

    // A row with no id: nothing is voided this time.
    const partial = fakeQuickBooks(() => ({ body: queryReply("Invoice", INVOICES) }));
    const second = clientFor(partial.fetchFn);
    const after = await collect(
      reconcileQuickBooks(second.client, { known: ["131"], homeCurrency: "USD" }),
    );
    expect(after.some((b) => b.voided)).toBe(false);
  });
});

describe("write-back", () => {
  const write = {
    id: "5f0c3a9e-1d6b-4c1e-9f55-1f2d1a7f0b11",
    reference: "SS-ABCDEF123456",
    status: "queued" as const,
    payload: {
      customer_id: "59",
      invoice_id: "131",
      amount: "400.00",
      date: "2026-12-04",
      payment_method_id: "2",
      note: "Recorded in Settle Swiftly",
    },
  };

  test("posts the payment against the invoice with our reference and request id", async () => {
    const qb = fakeQuickBooks(() => ({ body: PAYMENT_CREATED }));
    const { client } = clientFor(qb.fetchFn);
    const outcome = await pushPayment(client, write, "35");
    expect(outcome).toEqual({ status: "confirmed", quickBooksPaymentId: "177" });
    expect(qb.calls[0]?.params.get("requestid")).toBe(write.id);
    expect(qb.calls[0]?.body).toMatchObject({
      CustomerRef: { value: "59" },
      TotalAmt: 400,
      PaymentRefNum: "SS-ABCDEF123456",
      Line: [{ Amount: 400, LinkedTxn: [{ TxnId: "131", TxnType: "Invoice" }] }],
      PaymentMethodRef: { value: "2" },
      DepositToAccountRef: { value: "35" },
    });
  });

  test("a validation fault fails the write; a 429 leaves it queued", async () => {
    const refused = fakeQuickBooks(() => ({ status: 400, body: VALIDATION_FAULT }));
    const outcome = await pushPayment(clientFor(refused.fetchFn).client, write, null);
    expect(outcome.status).toBe("failed");

    const busy = fakeQuickBooks(() => ({ status: 429, body: {} }));
    expect((await pushPayment(clientFor(busy.fetchFn).client, write, null)).status).toBe("queued");
  });

  test("after a server error, finds the payment by reference instead of posting again", async () => {
    const qb = fakeQuickBooks((call) =>
      call.method === "POST"
        ? { status: 503, body: {} }
        : { body: queryReply("Payment", [PAYMENT_CREATED.Payment]) },
    );
    const outcome = await pushPayment(clientFor(qb.fetchFn).client, write, null);
    expect(outcome).toEqual({ status: "confirmed", quickBooksPaymentId: "177" });
    expect(qb.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });

  test("an unknown write is looked up first and not posted twice", async () => {
    const qb = fakeQuickBooks(() => ({ body: queryReply("Payment", [PAYMENT_CREATED.Payment]) }));
    const outcome = await pushPayment(
      clientFor(qb.fetchFn).client,
      { ...write, status: "unknown" },
      null,
    );
    expect(outcome.status).toBe("confirmed");
    expect(qb.calls.every((c) => c.method === "GET")).toBe(true);
    expect(qb.calls[0]?.query).toContain("CustomerRef = '59' AND TxnDate = '2026-12-04'");
  });
});
