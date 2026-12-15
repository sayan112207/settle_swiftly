# tally-gateway

A Cloudflare Worker that holds each paired Tally connector's WebSocket in its own Durable Object and
relays the app's Tally requests down it. It is deployed separately from the app. The protocol is
described in [`docs/tally-connector-protocol.md`](../../docs/tally-connector-protocol.md).

```
src/index.ts        routing: /health, /connect (connector upgrade), /connections/{id}/{tally|close} (app)
src/connection.ts   ConnectionObject: one socket, one request at a time, hibernation, ping/pong auto-reply
```

It imports the zod schemas from the app (`@/lib/tally/protocol`), so the two can't drift apart.

## Deploy

```sh
bun install                    # at the repository root: the gateway imports the app's zod schemas
cd workers/tally-gateway
bun install
npx wrangler secret put APP_SECRET --config wrangler.toml   # same value as the app's TALLY_GATEWAY_SECRET
bun run deploy                                              # wrangler deploy --config wrangler.toml
```

Then set the app's environment variables:

| App env                | Value                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TALLY_GATEWAY_URL`    | The Worker's URL, e.g. `https://tally-gateway.<account>.workers.dev` or a custom domain such as `https://connect.settleswiftly.com`. The app gives connectors this URL with `wss://…/connect`. |
| `TALLY_GATEWAY_SECRET` | A random value of 32 bytes or more, the same as `APP_SECRET` here.                                                                                                                             |

`APP_URL` in `wrangler.toml` must be the app's public origin. The gateway calls
`/api/v1/internal/tally/authenticate` and `/status` there.

**Always pass `--config wrangler.toml`.** The app's build leaves `.wrangler/deploy/config.json` at the
repo root, and without the flag wrangler picks that up and complains about two configs.

## Run locally

```sh
echo 'APP_SECRET=dev-secret' > .dev.vars        # gitignored
bun run dev -- --port 8790 --var APP_URL:http://127.0.0.1:3000
```

Set `TALLY_GATEWAY_URL=http://127.0.0.1:8790` and `TALLY_GATEWAY_SECRET=dev-secret` in the app's
`.env`.

## Typecheck

```sh
bun run typecheck
```

The repo's root `eslint` and `prettier` cover `workers/**`.

## Notes

- Free-plan Durable Objects with SQLite storage are enough. The object stores nothing. Hibernation
  means an idle connector costs no duration.
- On a deploy, every socket drops and the connectors reconnect with backoff, within about a minute.
- A request to an object with no socket gets `connector_offline` straight away. The app treats that
  as "try next pass".
