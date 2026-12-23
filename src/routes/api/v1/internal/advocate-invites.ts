import { createFileRoute } from "@tanstack/react-router";

import { createInvite } from "@/lib/services/advocate-invite.server";
import { ApiError, handleApi, json } from "@/lib/services/api.server";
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
          // shortcut: shares CRON_SECRET with the reminder jobs; separate secret
          // tracked in https://github.com/sayan112207/settle_swiftly/issues/69
          await requireCronSecret(request);
          // Only a truly empty body means no email lock. Anything else must be
          // valid JSON, so a typo can't create a link anyone may use.
          const text = await request.text();
          let body: unknown = {};
          if (text !== "") {
            try {
              body = JSON.parse(text);
            } catch {
              throw new ApiError(422, "validation_error", "The request body isn't valid JSON.");
            }
          }
          return json(await createInvite(body, new URL(request.url).origin), 201);
        }),
    },
  },
});
