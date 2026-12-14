import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { listDepositAccounts, setDepositAccount } from "@/lib/services/zoho.server";

/**
 * `GET /api/v1/integrations/zoho/deposit-accounts` — active bank and cash
 * accounts in Zoho. `PUT {account_id}` — where posted payments are deposited
 * (`null` leaves it to Zoho's default). Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/zoho/deposit-accounts")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "accounts_unavailable", message: "Couldn't load bank accounts from Zoho Books." },
          async () => json({ accounts: await listDepositAccounts(await resolveCaller()) }),
        ),
      PUT: ({ request }) =>
        handleApi(
          { code: "save_failed", message: "Couldn't save that. Please try again." },
          async () => {
            await setDepositAccount(await resolveCaller(), await readJsonBody(request));
            return new Response(null, { status: 204 });
          },
        ),
    },
  },
});
