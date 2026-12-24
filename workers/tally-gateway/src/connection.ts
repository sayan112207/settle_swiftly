/**
 * One paired connector: its WebSocket, and the Tally requests waiting on it.
 *
 * Uses the hibernation API, so an idle connector costs nothing: the object
 * sleeps between frames, and the connector's `{"type":"ping"}` heartbeat is
 * answered by the runtime without waking it. Requests are sent one at a time,
 * in arrival order: Tally is a desktop app and a second request mid-export
 * only makes both slower.
 */

import { DurableObject } from "cloudflare:workers";

import {
  connectorFrameSchema,
  gatewayCloseSchema,
  gatewayTallyRequestSchema,
  type GatewayFrame,
  type GatewayTallyReply,
} from "@/lib/tally/protocol";

import type { Env } from "./index";

type Pending = {
  resolve: (reply: GatewayTallyReply) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class ConnectionObject extends DurableObject<Env> {
  /** Requests sent to the connector and not yet answered, by request id. */
  private pending = new Map<string, Pending>();
  /** The tail of the one-at-a-time request queue. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
  }

  override async fetch(request: Request): Promise<Response> {
    const connectionId = request.headers.get("x-connection-id") ?? "";
    const { pathname } = new URL(request.url);
    if (pathname === "/connect") return this.accept(connectionId);
    if (pathname === "/tally") return this.relay(request);
    if (pathname === "/close") return this.close(request);
    return new Response("Not found.", { status: 404 });
  }

  /** Accepts the connector's socket, replacing any older one for this connection. */
  private accept(connectionId: string): Response {
    // Requests already sent down the old socket will never be answered on the
    // new one: release them now rather than leave them to time out.
    this.failAll("The connector reconnected before Tally answered.");
    for (const old of this.ctx.getWebSockets()) {
      this.send(old, { type: "bye", reason: "replaced" });
      old.close(4000, "replaced");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [connectionId]);
    this.send(server, { type: "welcome", connection_id: connectionId });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Sends one Tally request down the socket and waits for its answer. */
  private async relay(request: Request): Promise<Response> {
    const parsed = gatewayTallyRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "invalid request" }, { status: 400 });
    const run = this.queue.then(() => this.ask(parsed.data.body, parsed.data.timeout_ms));
    this.queue = run.catch(() => undefined);
    return Response.json(await run);
  }

  /** One request/response round trip over the socket. */
  private ask(body: string, timeoutMs: number): Promise<GatewayTallyReply> {
    const socket = this.ctx.getWebSockets()[0];
    if (!socket) {
      return Promise.resolve({
        ok: false,
        error: { code: "connector_offline", message: "The connector isn't connected." },
      });
    }
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: { code: "timeout", message: "Tally didn't answer in time." } });
      }, timeoutMs + 5_000);
      this.pending.set(id, { resolve, timer });
      this.send(socket, { type: "tally_request", id, body, timeout_ms: timeoutMs });
    });
  }

  /** The app disconnected this connection: say goodbye and close. */
  private async close(request: Request): Promise<Response> {
    const parsed = gatewayCloseSchema.safeParse(await request.json().catch(() => null));
    const reason = parsed.success ? parsed.data.reason : "revoked";
    for (const socket of this.ctx.getWebSockets()) {
      this.send(socket, { type: "bye", reason });
      socket.close(4001, reason);
    }
    this.failAll("The connector was disconnected.");
    return new Response(null, { status: 204 });
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(message);
    } catch {
      return;
    }
    const frame = connectorFrameSchema.safeParse(json);
    if (!frame.success) return;
    const connectionId = this.ctx.getTags(socket)[0] ?? "";

    switch (frame.data.type) {
      case "tally_response": {
        const waiting = this.pending.get(frame.data.id);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        this.pending.delete(frame.data.id);
        waiting.resolve(
          frame.data.ok
            ? { ok: true, status: frame.data.status, body: frame.data.body }
            : { ok: false, error: frame.data.error },
        );
        return;
      }
      case "hello":
        await this.report(connectionId, {
          connector_version: frame.data.connector_version,
          machine_name: frame.data.machine_name,
        });
        return;
      case "status":
        await this.report(connectionId, { tally_reachable: frame.data.tally_reachable });
        return;
    }
  }

  override async webSocketClose(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) this.failAll("The connector went offline.");
  }

  override async webSocketError(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) this.failAll("The connector went offline.");
  }

  /**
   * Answers every waiting request with `connection_lost`: each was already
   * sent down the socket, so Tally may have acted on it. (`connector_offline`
   * is only for a request that found no socket and was never sent.)
   */
  private failAll(message: string) {
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.resolve({ ok: false, error: { code: "connection_lost", message } });
      this.pending.delete(id);
    }
  }

  /** Relays the connector's state to the app, which marks it seen. Best effort. */
  private async report(connectionId: string, status: Record<string, unknown>): Promise<void> {
    try {
      await fetch(`${this.env.APP_URL}/api/v1/internal/tally/status`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.env.APP_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ connection_id: connectionId, ...status }),
      });
    } catch (error) {
      console.warn("status relay failed", error);
    }
  }

  private send(socket: WebSocket, frame: GatewayFrame): void {
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // A socket closing under us; its close handler cleans up.
    }
  }
}
