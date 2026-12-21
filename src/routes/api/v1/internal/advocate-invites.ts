import { createFileRoute } from "@tanstack/react-router";

import { createInvite } from "@/lib/services/advocate-invite.server";
import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";

/**
 * `POST /api/v1/internal/advocate-invites` `{ email?, note? }` — a one-use
 * invite link for a lawyer, valid for 7 days. Staff only: it needs the
 * internal bearer secret. `bun run invite:advocate` does the same from a
 * terminal with the service-role key.
 */
export const Route = createFileRoute("/api/v1/internal/advocate-invites")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi({ code: "invite_failed", message: "Couldn't create the invite." }, async () => {
          await requireCronSecret(request);
          const body = await request.json().catch(() => ({}));
          return json(await createInvite(body, new URL(request.url).origin), 201);
        }),
    },
  },
});
