import { createFileRoute } from "@tanstack/react-router";

import { handleApi, json } from "@/lib/services/api.server";
import { requireCronSecret } from "@/lib/services/internal-auth.server";
import { purgeExpiredChats } from "@/lib/services/legal-api.server";

/**
 * `POST /api/v1/internal/legal/purge` — deletes matter chats whose 60-day
 * retention (plus any extensions) has run out. Called daily by the
 * `legal-chat-purge` cron job; see
 * `supabase/migrations/20261221130000_legal_chat_retention_encryption.sql`.
 *
 * Safe to run twice: the database re-checks each matter's expiry under a lock.
 */
export const Route = createFileRoute("/api/v1/internal/legal/purge")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handleApi(
          { code: "purge_failed", message: "The chat retention purge failed." },
          async () => {
            // shortcut: shares CRON_SECRET with the reminder jobs; separate secret
            // tracked in https://github.com/sayan112207/settle_swiftly/issues/69
            await requireCronSecret(request);
            return json(await purgeExpiredChats());
          },
        ),
    },
  },
});
