import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AuthForm } from "@/components/auth/AuthForm";
import { isInviteToken } from "@/lib/services/advocate-invite-token";
import { signUpWithPassword } from "@/lib/services/auth.service";
import { signUpSchema } from "@/lib/schemas/auth.schema";

export const Route = createFileRoute("/signup")({
  // An advocate invite token, so a lawyer signing up lands back on their invite.
  validateSearch: (search: Record<string, unknown>): { invite?: string } =>
    typeof search["invite"] === "string" && isInviteToken(search["invite"])
      ? { invite: search["invite"] }
      : {},
  component: SignUpPage,
  head: () => ({ meta: [{ title: "Create your account — Settle Swiftly" }] }),
});

/** Account creation; returns to an advocate invite when one is in the URL. */
function SignUpPage() {
  const { invite } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <AuthForm
      mode="sign-up"
      notice={notice}
      invite={invite}
      onSubmit={async (values) => {
        const parsed = signUpSchema.safeParse(values);
        if (!parsed.success) {
          return parsed.error.issues[0]?.message ?? "Check your details and try again.";
        }

        const result = await signUpWithPassword({ data: parsed.data });

        if (result.status === "error") return result.message;

        if (result.status === "confirm-email") {
          // Email confirmation is on in the project, so there is no session yet.
          setNotice(
            invite
              ? `Check ${parsed.data.email} for a confirmation link. Once you've clicked it, open your invite link again to finish.`
              : `Check ${parsed.data.email} for a confirmation link. Once you've clicked it, sign in to finish setting up.`,
          );
          return null;
        }

        // As on sign-in: whoever used this tab before may still be cached.
        queryClient.clear();
        if (invite) await navigate({ to: "/invite/$token", params: { token: invite } });
        else await navigate({ to: "/onboarding" });
        return null;
      }}
    />
  );
}
