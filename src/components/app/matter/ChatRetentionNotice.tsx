import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { AppButton } from "@/components/app/AppButton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatLongDate } from "@/lib/format";
import type { MatterDetail } from "@/lib/schemas/legal";
import { featureErrorMessage } from "@/lib/services/feature-api";
import { extendMatterChat, legalQueryKeys, type MatterViewer } from "@/lib/services/legal";
import { CHAT_EXTENSION_DAYS, chatRetention } from "@/lib/services/legal-rules";

/** Session key so "Not now" holds until this expiry date changes. */
function dismissKey(matterId: string, expiresAt: string): string {
  return `chat-retention-dismissed:${matterId}:${expiresAt}`;
}

/** Whether the popup was already dismissed for this matter and expiry. */
function wasDismissed(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** "in 1 day", "in 5 days". */
function inDays(days: number): string {
  return days === 1 ? "in 1 day" : `in ${days} days`;
}

/**
 * The chat's retention, 7 days out: a banner on both sides, and for the
 * advocate a one-time popup with Extend. Renders nothing while the chat has
 * more than 7 days left.
 */
export function ChatRetentionNotice({
  detail,
  viewer,
  advocateName,
}: {
  detail: MatterDetail;
  viewer: MatterViewer;
  /** Stamped on the mock event; the server uses the signed-in advocate. */
  advocateName: string;
}) {
  const queryClient = useQueryClient();
  const retention = chatRetention(detail);
  const warnKey =
    retention.state === "kept" && retention.warn
      ? dismissKey(detail.matter_id, retention.expiresAt)
      : null;
  // Derived from the warning key, not set once at mount: a warning that
  // starts after the page opened still pops up, and one closed for this
  // matter and expiry stays closed.
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const popupOpen =
    viewer === "advocate" && warnKey !== null && warnKey !== closedKey && !wasDismissed(warnKey);

  const extend = useMutation({
    mutationFn: () => extendMatterChat(detail.matter_id, advocateName),
    onSuccess: async (result) => {
      setClosedKey(warnKey);
      await queryClient.invalidateQueries({ queryKey: legalQueryKeys.all });
      toast(`Chat kept until ${formatLongDate(result.chat_expires_at)}.`);
    },
    onError: (error) => toast(featureErrorMessage(error, "Couldn't extend this chat.")),
  });

  if (retention.state !== "kept" || !retention.warn || warnKey === null) return null;

  const deletedOn = formatLongDate(retention.expiresAt);

  /** Closes the popup and remembers it for this session. */
  function dismiss() {
    setClosedKey(warnKey);
    try {
      sessionStorage.setItem(warnKey as string, "1");
    } catch {
      // Private mode: the popup may show again on the next open, which is harmless.
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-warn-edge bg-warn-tint px-4 py-2.5">
        <p className="text-prose font-semibold text-warn">
          Messages and files in this chat will be deleted {inDays(retention.daysLeft)}, on{" "}
          {deletedOn}.
          {viewer === "business" && detail.advocate
            ? ` ${detail.advocate.name} can keep them longer.`
            : ""}
        </p>
        {viewer === "advocate" ? (
          <AppButton variant="secondary" loading={extend.isPending} onClick={() => extend.mutate()}>
            Keep {CHAT_EXTENSION_DAYS} more days
          </AppButton>
        ) : null}
      </div>

      {viewer === "advocate" ? (
        <Dialog open={popupOpen} onOpenChange={(open) => !open && dismiss()}>
          <DialogContent className="app-theme rounded-card border-hairline bg-card p-5 sm:max-w-[440px]">
            <DialogTitle className="text-section font-bold tracking-tight text-fg">
              This chat will be deleted {inDays(retention.daysLeft)}
            </DialogTitle>
            <DialogDescription className="mt-2 text-prose font-normal text-fg-soft">
              Messages and files with {detail.client_name} about {detail.account_name} are deleted
              on {deletedOn}. Extend to keep them for another {CHAT_EXTENSION_DAYS} days. The matter
              and its history stay either way.
            </DialogDescription>
            <div className="mt-5 flex justify-end gap-2">
              <AppButton variant="secondary" onClick={dismiss}>
                Not now
              </AppButton>
              <AppButton loading={extend.isPending} onClick={() => extend.mutate()}>
                Extend {CHAT_EXTENSION_DAYS} days
              </AppButton>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
