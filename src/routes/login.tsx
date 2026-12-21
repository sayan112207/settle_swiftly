import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AuthForm } from "@/components/auth/AuthForm";
import { isInviteToken } from "@/lib/services/advocate-invite-token";
import { signInWithPassword } from "@/lib/services/auth.service";
import { signInSchema } from "@/lib/schemas/auth.schema";

/** Set by /auth/callback when the Google handshake doesn't complete. */
const OAUTH_REASONS: Record<string, string> = {
  "oauth-cancelled": "Google sign-in was cancelled. You can try again or use your password.",
  "oauth-missing-code": "That Google sign-in didn't complete. Please try again.",
  "oauth-failed": "We couldn't finish signing you in with Google. Please try again.",
};

export const Route = createFileRoute("/login")({
  // The key is omitted rather than set to `undefined` on purpose: under
  // `exactOptionalPropertyTypes`, returning `{ reason: undefined }` would type
  // as a required property and force every `<Link to="/login">` in the app to
  // pass a search object.
  validateSearch: (search: Record<string, unknown>): { reason?: string; invite?: string } => ({
    ...(typeof search["reason"] === "string" ? { reason: search["reason"] } : {}),
    ...(typeof search["invite"] === "string" && isInviteToken(search["invite"])
      ? { invite: search["invite"] }
      : {}),
  }),
  component: LoginPage,
  head: () => ({ meta: [{ title: "Sign in — Settle Swiftly" }] }),
});

/** Email and password sign-in; returns to an advocate invite when one is in the URL. */
function LoginPage() {
  const { reason, invite } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const oauthMessage = reason ? OAUTH_REASONS[reason] : undefined;

  return (
    <AuthForm
      mode="sign-in"
      initialError={oauthMessage ?? null}
      invite={invite}
      onSubmit={async (values) => {
        const parsed = signInSchema.safeParse(values);
        if (!parsed.success) {
          return parsed.error.issues[0]?.message ?? "Check your details and try again.";
        }

        const result = await signInWithPassword({ data: parsed.data });
        if (result.status === "error") return result.message;

        // A session that expired never passed through sign-out, so the last
        // user's data may still be cached in this tab.
        queryClient.clear();
        // A lawyer from an invite link goes back to it. Otherwise /app decides
        // where they land — /onboarding, or /advocate for an advocate.
        if (invite) await navigate({ to: "/invite/$token", params: { token: invite } });
        else await navigate({ to: "/app" });
        return null;
      }}
    />
  );
}
