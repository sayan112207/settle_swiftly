/**
 * Every message that crosses a process boundary in the Tally integration.
 *
 *   connector ⇄ gateway   JSON frames over one WebSocket (wss://)
 *   app       → gateway   HTTP, `Authorization: Bearer <TALLY_GATEWAY_SECRET>`
 *   gateway   → app       HTTP, same secret, to /api/v1/internal/tally/*
 *
 * The Go connector (connector/protocol.go) mirrors the first group by hand;
 * change both together and bump PROTOCOL_VERSION when a change isn't
 * backwards-compatible. docs/tally-connector-protocol.md has examples.
 */

import { z } from "zod";

export const PROTOCOL_VERSION = 1;

/** Tally replies can be large on a first sync; the connector refuses bigger ones. */
export const MAX_TALLY_REPLY_BYTES = 8 * 1024 * 1024;

/** How long one Tally request may take before the connector gives up. */
export const DEFAULT_TALLY_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Connector → gateway
// ---------------------------------------------------------------------------

export const helloFrameSchema = z.object({
  type: z.literal("hello"),
  protocol: z.number().int().positive(),
  connector_version: z.string().max(40),
  machine_name: z.string().max(120),
  os: z.string().max(80),
});

/** Sent on connect and whenever Tally's reachability changes. */
export const statusFrameSchema = z.object({
  type: z.literal("status"),
  tally_reachable: z.boolean(),
  tally_port: z.number().int().min(1).max(65535),
});

/**
 * Why the connector has no answer from Tally. `tally_unreachable` and `busy`
 * mean the request never reached Tally; `no_reply`, `timeout` and the rest
 * mean it may have.
 */
export const tallyErrorCodeSchema = z.enum([
  "tally_unreachable",
  "no_reply",
  "timeout",
  "http_error",
  "too_large",
  "busy",
]);

export const tallyResponseFrameSchema = z.discriminatedUnion("ok", [
  z.object({
    type: z.literal("tally_response"),
    id: z.string().uuid(),
    ok: z.literal(true),
    status: z.number().int(),
    body: z.string(),
  }),
  z.object({
    type: z.literal("tally_response"),
    id: z.string().uuid(),
    ok: z.literal(false),
    error: z.object({ code: tallyErrorCodeSchema, message: z.string().max(500) }),
  }),
]);

export const connectorFrameSchema = z.union([
  helloFrameSchema,
  statusFrameSchema,
  tallyResponseFrameSchema,
]);

export type ConnectorFrame = z.infer<typeof connectorFrameSchema>;
export type TallyResponseFrame = z.infer<typeof tallyResponseFrameSchema>;

// ---------------------------------------------------------------------------
// Gateway → connector
// ---------------------------------------------------------------------------

export const tallyRequestFrameSchema = z.object({
  type: z.literal("tally_request"),
  id: z.string().uuid(),
  body: z.string(),
  timeout_ms: z.number().int().positive().max(300_000),
});

export const welcomeFrameSchema = z.object({
  type: z.literal("welcome"),
  connection_id: z.string().uuid(),
});

/** The server is closing this connection on purpose; don't reconnect with this token. */
export const byeFrameSchema = z.object({
  type: z.literal("bye"),
  reason: z.enum(["revoked", "replaced"]),
});

export const gatewayFrameSchema = z.union([
  tallyRequestFrameSchema,
  welcomeFrameSchema,
  byeFrameSchema,
]);

export type GatewayFrame = z.infer<typeof gatewayFrameSchema>;

// ---------------------------------------------------------------------------
// App → gateway (HTTP)
// ---------------------------------------------------------------------------

/** `POST /connections/{id}/tally` */
export const gatewayTallyRequestSchema = z.object({
  body: z.string().min(1),
  timeout_ms: z.number().int().positive().max(300_000).default(DEFAULT_TALLY_TIMEOUT_MS),
});

/** Its reply: Tally's answer, or why there wasn't one. */
export const gatewayTallyReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), status: z.number().int(), body: z.string() }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      // `connector_offline`: no socket, so nothing was sent. `connection_lost`:
      // the socket went while a request was out, which may have reached Tally.
      code: z.union([
        tallyErrorCodeSchema,
        z.literal("connector_offline"),
        z.literal("connection_lost"),
      ]),
      message: z.string(),
    }),
  }),
]);

export type GatewayTallyReply = z.infer<typeof gatewayTallyReplySchema>;

/** `POST /connections/{id}/close` */
export const gatewayCloseSchema = z.object({ reason: z.enum(["revoked", "replaced"]) });

// ---------------------------------------------------------------------------
// Gateway → app (HTTP, /api/v1/internal/tally/*)
// ---------------------------------------------------------------------------

/** `POST /api/v1/internal/tally/authenticate` */
export const authenticateRequestSchema = z.object({ token: z.string().min(32).max(200) });
export const authenticateReplySchema = z.object({
  connection_id: z.string().uuid(),
  org_id: z.string().uuid(),
});

/** `POST /api/v1/internal/tally/status` */
export const statusReportSchema = z.object({
  connection_id: z.string().uuid(),
  connector_version: z.string().max(40).optional(),
  machine_name: z.string().max(120).optional(),
  tally_reachable: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Connector → app (HTTP, before it has a token)
// ---------------------------------------------------------------------------

/** `POST /api/v1/connector/pair` */
export const pairRequestSchema = z.object({
  code: z.string().trim().min(8).max(16),
  machine_name: z.string().trim().max(120),
  connector_version: z.string().trim().max(40),
});

export const pairReplySchema = z.object({
  /** Shown once. The connector stores it; we store only its SHA-256. */
  device_token: z.string(),
  connection_id: z.string().uuid(),
  /** Where to open the WebSocket. */
  gateway_url: z.string().url(),
});
