import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { chooseOrganization, listOrganizations } from "@/lib/services/zoho.server";

/**
 * `GET /api/v1/integrations/zoho/organizations` — the Books organisations the
 * connected login can see. `POST {organization_id}` — choose the one to sync.
 * Only before the first sync; switching later is a reconnect.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/organizations")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          {
            code: "organizations_unavailable",
            message: "Couldn't load your Zoho Books organisations.",
          },
          async () => json({ organizations: await listOrganizations(await resolveCaller()) }),
        ),
      POST: ({ request }) =>
        handleApi(
          {
            code: "choose_failed",
            message: "Couldn't choose that organisation. Please try again.",
          },
          async () =>
            json(await chooseOrganization(await resolveCaller(), await readJsonBody(request))),
        ),
    },
  },
});
