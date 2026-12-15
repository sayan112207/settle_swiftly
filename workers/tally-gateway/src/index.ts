/**
 * Tally gateway: the one place a customer's connector connects to.
 *
 *   GET  /connect                    connector opens its WebSocket here
 *                                    (`Authorization: Bearer <device token>`)
 *   POST /connections/{id}/tally     app → Tally, via that connection's socket
 *   POST /connections/{id}/close     app drops a connection (disconnect)
 *   GET  /health
 *
 * Every connection lives in its own Durable Object, named by connection id,
 * which owns the socket. The app is the only judge of who a device token
 * belongs to: on connect the gateway asks it, and it never stores tokens.
 */

import { ConnectionObject } from "./connection";

export { ConnectionObject };

export interface Env {
  CONNECTIONS: DurableObjectNamespace<ConnectionObject>;
  /** The app's origin, e.g. https://settleswiftly.com */
  APP_URL: string;
  /** Shared with the app's TALLY_GATEWAY_SECRET. */
  APP_SECRET: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") return new Response("ok");

    if (url.pathname === "/connect") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected a WebSocket upgrade.", { status: 426 });
      }
      const token = bearer(request);
      if (!token) return new Response("Missing device token.", { status: 401 });
      let connection: Awaited<ReturnType<typeof authenticate>>;
      try {
        connection = await authenticate(env, token);
      } catch (error) {
        console.error("authenticate failed", error);
        return new Response("Couldn't check the connector; try again shortly.", { status: 503 });
      }
      if (!connection)
        return new Response("This connector has been disconnected.", { status: 401 });
      const stub = env.CONNECTIONS.get(env.CONNECTIONS.idFromName(connection.connection_id));
      const forwarded = new Request(new URL("/connect", request.url), request);
      forwarded.headers.set("x-connection-id", connection.connection_id);
      forwarded.headers.delete("authorization");
      return stub.fetch(forwarded);
    }

    const match = /^\/connections\/([^/]+)\/(tally|close)$/.exec(url.pathname);
    if (match && request.method === "POST") {
      if (!(await secretsMatch(bearer(request) ?? "", env.APP_SECRET))) {
        return new Response("Unauthorized.", { status: 401 });
      }
      const [, connectionId = "", action = ""] = match;
      if (!UUID.test(connectionId)) return new Response("Unknown connection.", { status: 404 });
      const stub = env.CONNECTIONS.get(env.CONNECTIONS.idFromName(connectionId));
      const forwarded = new Request(new URL(`/${action}`, request.url), request);
      forwarded.headers.set("x-connection-id", connectionId);
      return stub.fetch(forwarded);
    }

    return new Response("Not found.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/** Asks the app which connection a device token belongs to. Null when revoked or unknown. */
async function authenticate(
  env: Env,
  token: string,
): Promise<{ connection_id: string; org_id: string } | null> {
  const response = await fetch(`${env.APP_URL}/api/v1/internal/tally/authenticate`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.APP_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (response.status === 401) {
    // Only the app's word that the device is revoked unpairs the connector.
    // Any other 401 is the app refusing this gateway's own secret, which the
    // connector must treat as an outage and retry, not as a disconnect.
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    if (body?.error?.code === "device_revoked") return null;
    throw new Error("the app refused the gateway's secret");
  }
  if (!response.ok) throw new Error(`authenticate answered ${response.status}`);
  const body = (await response.json()) as { connection_id?: unknown; org_id?: unknown };
  return typeof body.connection_id === "string" && typeof body.org_id === "string"
    ? { connection_id: body.connection_id, org_id: body.org_id }
    : null;
}

/** The token from `Authorization: Bearer …`. */
function bearer(request: Request): string | null {
  const match = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

/** Constant-time comparison of two secrets, by comparing their SHA-256 digests. */
async function secretsMatch(presented: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(presented), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
