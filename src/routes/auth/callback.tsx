import { createFileRoute, redirect } from "@tanstack/react-router";

import { completeOAuth } from "@/lib/services/auth.service";

/**
 * Where Google sends the browser back to.
 *
 * The exchange happens in the loader rather than in a component effect: the
 * loader runs during SSR on this first full page load, so the session cookie is
 * written before anything renders and there is no signed-out flash.
 *
 * `?error=` arrives when the user cancels at Google's consent screen.
 */
export const Route = createFileRoute("/auth/callback")({
  // Keys are omitted rather than set to `undefined` so they stay genuinely
  // optional under `exactOptionalPropertyTypes` — see the note in login.tsx.
  validateSearch: (search: Record<string, unknown>): { code?: string; error?: string } => ({
    ...(typeof search["code"] === "string" ? { code: search["code"] } : {}),
    ...(typeof search["error"] === "string" ? { error: search["error"] } : {}),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => {
    // A cancelled or failed attempt still hands back the invite, so /login
    // keeps it for a retry or a password sign-in.
    const code = deps.error ? undefined : deps.code;
    const result = await completeOAuth({ data: code ? { code } : {} });
    if (!result.ok) {
      const reason = deps.error
        ? "oauth-cancelled"
        : !deps.code
          ? "oauth-missing-code"
          : "oauth-failed";
      throw redirect({
        to: "/login",
        search: { reason, ...(result.invite ? { invite: result.invite } : {}) },
      });
    }

    // A lawyer who came from an invite link goes back to it.
    if (result.invite) throw redirect({ to: "/invite/$token", params: { token: result.invite } });
    // /app sends them on to /onboarding if this is a first sign-in.
    throw redirect({ to: "/app" });
  },
  component: () => null,
});
