import { createFileRoute } from "@tanstack/react-router";

import { acceptInvite } from "@/lib/services/advocate-invite.server";
import { handleApi, json } from "@/lib/services/api.server";

/** `POST /api/v1/advocate-invites/{token}/accept` — saves the lawyer's details and links this login. */
export const Route = createFileRoute("/api/v1/advocate-invites/$token/accept")({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        handleApi(
          { code: "accept_failed", message: "Couldn't save your details. Please try again." },
          async () =>
            json(await acceptInvite(params.token, await request.json().catch(() => null))),
        ),
    },
  },
});
