# Tally connector protocol (v1)

How the Windows connector, the gateway Worker and the app talk. The source of truth is
`src/lib/tally/protocol.ts` (zod) and `connector/protocol.go` (Go mirror). Keep them in step;
bump `PROTOCOL_VERSION` on any breaking change.

```
TallyPrime :9000 ⇄ connector (Windows) ══ wss ══▶ gateway Worker (Durable Object per connection)
                                                      ▲            │
                                     POST /connections/{id}/tally  │ POST /api/v1/internal/tally/{authenticate,status}
                                                      │            ▼
                                                    app (TanStack Start) ──▶ Supabase
```

The connector only makes **outbound** connections (443 to the app and the gateway, plus
`127.0.0.1:9000` to Tally). Nothing listens on the customer's machine, and we never ask them to
open a port.

## 1. Pairing (connector → app, HTTPS)

1. An owner or admin presses **Connect Tally** in Settings: `POST /api/v1/integrations/tally/pairing-codes`
   returns an 8-character code (`ABCD-EFGH`, 10-minute TTL). We store only its SHA-256.
2. On the Tally machine: `settle-connector pair ABCD-EFGH`, which calls
   `POST /api/v1/connector/pair` with `{code, machine_name, connector_version}`.
3. The app redeems the code once (`tally_redeem_pairing_code`), creates the `tally_connections`
   row, and returns `{device_token, connection_id, gateway_url}`. The token is shown once; we keep
   only its SHA-256. The connector stores it in Windows Credential Manager.

One live connection per org. Pairing again revokes the old connection, and the app asks the gateway
to send the old socket `bye {reason:"replaced"}` and close it. That close is best effort: if it
doesn't arrive, the old connector is refused when it next reconnects, since its token no longer
resolves.

## 2. Connecting (connector → gateway, WebSocket)

`GET {gateway_url}` (`wss://…/connect`) with `Authorization: Bearer <device_token>`.

The gateway calls `POST {APP_URL}/api/v1/internal/tally/authenticate` (bearer `APP_SECRET`) with
`{token}`. Returns `{connection_id, org_id}` or 401. The gateway then hands the socket to the Durable
Object named by `connection_id`.

- 401 at upgrade means the token is revoked: the connector deletes it and exits (no retry loop).
- Any other failure: reconnect with exponential backoff (1 s → 5 min, with jitter).

### Frames (JSON text, one per message)

| Direction           | `type`           | Fields                                                | Notes                                                                              |
| ------------------- | ---------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| gateway → connector | `welcome`        | `connection_id`                                       | First frame after accept.                                                          |
| connector → gateway | `hello`          | `protocol`, `connector_version`, `machine_name`, `os` | Sent on `welcome`.                                                                 |
| connector → gateway | `status`         | `tally_reachable`, `tally_port`                       | On connect, then every 60 s. Forwarded to `/internal/tally/status`.                |
| gateway → connector | `tally_request`  | `id` (uuid), `body` (XML), `timeout_ms`               | One at a time per connection.                                                      |
| connector → gateway | `tally_response` | `id`, `ok:true`, `status`, `body`                     | Tally's HTTP status and body, decoded to UTF-8.                                    |
| connector → gateway | `tally_response` | `id`, `ok:false`, `error{code,message}`               | `tally_unreachable` · `no_reply` · `timeout` · `http_error` · `too_large` · `busy` |
| gateway → connector | `bye`            | `reason`: `revoked` \| `replaced`                     | Then close. `revoked` → delete token, exit. `replaced` → exit.                     |

Keepalive: the connector sends the JSON frame `{"type":"ping"}` every 30 s; the Durable Object
auto-responds with exactly `{"type":"pong"}` without waking (hibernation API). The match is on the
exact string, so the frame has no other fields or spaces.

Which errors prove nothing reached Tally: `tally_unreachable` (the connector's dial to Tally failed)
and `busy` (the request never left the connector's queue), plus the gateway's own
`connector_offline` (no socket, so nothing was sent). Every other failure (`no_reply`, `timeout`,
the gateway's `connection_lost` when the socket drops with a request out) may have reached Tally,
so a write that gets one is searched for by its marker before it is sent again.

Limits: Tally replies over 8 MB are refused (`too_large`). The connector queues up to 16 requests
and answers `busy` beyond that. The gateway relays one request at a time per connection anyway,
because Tally handles requests serially.

## 3. App → gateway (HTTPS, bearer `TALLY_GATEWAY_SECRET` = gateway `APP_SECRET`)

| Call                           | Body                  | Reply                                                                                                                  |
| ------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `POST /connections/{id}/tally` | `{body, timeout_ms?}` | `{ok:true,status,body}` or `{ok:false,error{code,message}}`, with `connector_offline` added when no socket is attached |
| `POST /connections/{id}/close` | `{reason}`            | `204`; sends `bye` and fails in-flight requests                                                                        |
| `GET /health`                  | –                     | `ok`                                                                                                                   |

## 4. Security notes

- The device token is the only credential on the customer's machine. It is scoped to one org's Tally
  connection, revocable from Settings (`tally_disconnect`), and never leaves Credential Manager except
  in the `Authorization` header over TLS.
- The connector talks to Tally on loopback only. With `allow_lan` set in its config it can reach a
  Tally server on a **private** address (10/8, 172.16/12, 192.168/16), never a public one.
- The connector never runs arbitrary commands: it POSTs the request body to Tally and returns the
  answer. Writes into Tally are XML `Import` requests built by the app (`receiptVoucherRequest`) and
  only exist after an owner/admin approves them (`tally_approve_write`).
- Constant-time comparison for `APP_SECRET`. Gateway secrets and device tokens are never logged.
