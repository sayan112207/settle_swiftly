import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json, readJsonBody, resolveCaller } from "@/lib/services/api.server";
import { listDepositAccounts, setDepositAccount } from "@/lib/services/quickbooks.server";

/**
 * `GET /api/v1/integrations/quickbooks/deposit-accounts` — active bank accounts
 * and Undeposited Funds in QuickBooks. `PUT {account_id}` — where posted
 * payments are deposited (`null` leaves it to QuickBooks, which uses
 * Undeposited Funds). Owners and admins only.
 */
export const Route = createFileRoute("/api/v1/integrations/quickbooks/deposit-accounts")({
  server: {
    handlers: {
      GET: () =>
        handleApi(
          { code: "accounts_unavailable", message: "Couldn't load bank accounts from QuickBooks." },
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
