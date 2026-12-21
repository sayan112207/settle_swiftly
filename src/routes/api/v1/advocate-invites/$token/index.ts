import { createFileRoute } from "@tanstack/react-router";

import { getInviteStatus } from "@/lib/services/advocate-invite.server";
import { handleApi, json } from "@/lib/services/api.server";

/** `GET /api/v1/advocate-invites/{token}` — whether the invite can still be used. */
export const Route = createFileRoute("/api/v1/advocate-invites/$token/")({
  server: {
    handlers: {
      GET: ({ params }) =>
        handleApi(
          { code: "load_failed", message: "Couldn't check this invite. Please try again." },
          async () => json(await getInviteStatus(params.token)),
        ),
    },
  },
});
