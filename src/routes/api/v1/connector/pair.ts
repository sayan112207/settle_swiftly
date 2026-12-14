import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody } from "@/lib/services/api.server";
import { redeemPairing } from "@/lib/services/tally.server";

/**
 * `POST /api/v1/connector/pair` — the connector swaps a pairing code for its
 * device token. No session: the code is the credential, and it works once,
 * for 10 minutes.
 *
 * TODO before launch: rate-limit by IP (Cloudflare rate limiting rule on this
 * path). An 8-character code from a 31-letter alphabet is ~8.5e11 guesses,
 * but nothing should be guessable without limit.
 */
export const Route = createFileRoute("/api/v1/connector/pair")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          { code: "pairing_failed", message: "Pairing failed. Please try again." },
          async () => json(await redeemPairing(await readJsonBody(request)), 201),
        ),
    },
  },
});
