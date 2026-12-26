import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";

import { AuthShell, authInputClass, authSubmitClass } from "@/components/auth/AuthShell";
import { isInviteToken, RESET_INVITE_KEY } from "@/lib/services/advocate-invite-token";
import { startPasswordReset, updatePassword } from "@/lib/services/auth.service";
import { resetPasswordSchema } from "@/lib/schemas/auth.schema";

export const Route = createFileRoute("/reset-password")({
  // `code` is what Supabase appends to the emailed link; `error` is what it
  // appends instead when the link is expired or used.
  validateSearch: (search: Record<string, unknown>): { code?: string; error?: string } => ({
    ...(typeof search["code"] === "string" && search["code"] ? { code: search["code"] } : {}),
    ...(typeof search["error"] === "string" || typeof search["error_code"] === "string"
      ? { error: String(search["error_code"] ?? search["error"]) }
      : {}),
  }),
  loaderDeps: ({ search }) => ({ code: search.code, error: search.error }),
  // A refused link must never fall back to a reset already open in this browser.
  loader: ({ deps }) =>
    deps.error
      ? { status: "expired" as const }
      : startPasswordReset({ data: deps.code ? { code: deps.code } : {} }),
  component: ResetPasswordPage,
  head: () => ({ meta: [{ title: "Choose a new password — Settle Swiftly" }] }),
});

/** Lands from the emailed link and sets a new password for that account. */
function ResetPasswordPage() {
  const reset = Route.useLoaderData();
  const { status } = reset;
  // The account this page opened for. The loader reruns after the URL cleanup
  // and could return a later reset's account; the save must not follow it.
  const [openedAccount] = useState(() => (reset.status === "ready" ? reset.account : null));
  const { code } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Supabase can also report a refused link in the URL fragment, which only the
  // browser sees. Null until checked; the form stays unusable until then.
  const [fragmentError, setFragmentError] = useState<boolean | null>(null);
  useEffect(() => {
    setFragmentError(new URLSearchParams(window.location.hash.slice(1)).has("error"));
  }, []);

  // The code is single-use: drop it from the URL so a reload doesn't spend it again.
  useEffect(() => {
    if (status === "ready" && code) {
      void navigate({ to: "/reset-password", search: {}, replace: true });
    }
  }, [status, code, navigate]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending || fragmentError !== false) return;
    setError(null);
    if (!openedAccount) return;
    const parsed = resetPasswordSchema.safeParse({ password, account: openedAccount });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your password and try again.");
      return;
    }
    setPending(true);
    try {
      const result = await updatePassword({ data: parsed.data });
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      queryClient.clear();
      // An advocate who started from an invite goes back to it, as sign-in does.
      const invite = localStorage.getItem(RESET_INVITE_KEY);
      localStorage.removeItem(RESET_INVITE_KEY);
      if (invite && isInviteToken(invite)) {
        await navigate({ to: "/invite/$token", params: { token: invite } });
      } else {
        await navigate({ to: "/app" });
      }
    } catch {
      setError("Couldn't reach the server. Please try again.");
    } finally {
      setPending(false);
    }
  }

  if (status === "expired" || fragmentError) {
    return (
      <AuthShell
        title="This link has expired"
        subtitle="Reset links work once, for an hour. Use the newest email, in the browser that asked for it."
      >
        <Link to="/forgot-password" className={`mt-6 block text-center ${authSubmitClass}`}>
          Send a new link
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="This link has signed you in. Save a new password to finish."
    >
      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
        <div>
          <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-ink">
            New password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={pending}
            aria-invalid={!!error}
            aria-describedby={error ? "reset-error" : "reset-hint"}
            className={authInputClass}
          />
          <p id="reset-hint" className="mt-1.5 text-xs text-ink-muted">
            At least 8 characters.
          </p>
        </div>
        {error && (
          <p id="reset-error" role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={pending || fragmentError !== false}
          className={authSubmitClass}
        >
          {pending ? "Saving…" : "Save password"}
        </button>
      </form>
    </AuthShell>
  );
}
