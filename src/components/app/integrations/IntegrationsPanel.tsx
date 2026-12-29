import { useNavigate, useSearch } from "@tanstack/react-router";
import { X } from "lucide-react";

import { OAuthCard } from "@/components/app/integrations/OAuthCard";
import { TallyCard } from "@/components/app/integrations/TallyCard";
import { connectResultMessage } from "@/lib/integration-results";

/** Settings → Integrations: the three accounting systems. */
export function IntegrationsPanel({ canEdit }: { canEdit: boolean }) {
  const search = useSearch({ from: "/app/settings" });
  const navigate = useNavigate();
  const outcome = connectResultMessage(search.integration, search.result);
  return (
    <div className="space-y-4">
      <header>
        <h2 className="text-section font-bold tracking-tight text-fg">Integrations</h2>
        <p className="mt-1 text-prose text-fg-soft">
          Connect your accounting software so invoices and payments stay in step. Syncs every 15
          minutes.
        </p>
      </header>
      {outcome ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-4 rounded-card px-4 py-3 text-body font-semibold ${
            outcome.ok ? "bg-accent-tint text-accent" : "bg-warn-tint text-warn"
          }`}
        >
          {outcome.message}
          <button
            type="button"
            aria-label="Dismiss"
            className="cursor-pointer"
            onClick={() =>
              navigate({ to: "/app/settings", search: { section: "integrations" }, replace: true })
            }
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      ) : null}
      <OAuthCard provider="zoho" canEdit={canEdit} />
      <TallyCard canEdit={canEdit} />
      <OAuthCard provider="quickbooks" canEdit={canEdit} />
    </div>
  );
}
