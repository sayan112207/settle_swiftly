import { useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";

import {
  AuthShell,
  authInputClass,
  authNoticeClass,
  authSubmitClass,
} from "@/components/auth/AuthShell";
import { isInviteToken, RESET_INVITE_KEY } from "@/lib/services/advocate-invite-token";
import { requestPasswordReset } from "@/lib/services/auth.service";
import { forgotPasswordSchema } from "@/lib/schemas/auth.schema";

export const Route = createFileRoute("/forgot-password")({
  // An advocate invite from /login, kept so recovery can end back on it.
  validateSearch: (search: Record<string, unknown>): { invite?: string } =>
    typeof search["invite"] === "string" && isInviteToken(search["invite"])
      ? { invite: search["invite"] }
      : {},
  component: ForgotPasswordPage,
  head: () => ({ meta: [{ title: "Reset your password — Settle Swiftly" }] }),
});

/** Asks for an email and sends a reset link, without saying whether the account exists. */
function ForgotPasswordPage() {
  const { invite } = Route.useSearch();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your email and try again.");
      return;
    }
    setPending(true);
    try {
      await requestPasswordReset({ data: parsed.data });
      // Replaced on every request, so an old invite never outlives a new reset.
      if (invite) localStorage.setItem(RESET_INVITE_KEY, invite);
      else localStorage.removeItem(RESET_INVITE_KEY);
      setSentTo(parsed.data.email);
    } catch {
      setError("Couldn't reach the server. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="We'll email you a link to choose a new one."
      footer={
        <>
          Remembered it?{" "}
          <Link
            to="/login"
            search={invite ? { invite } : {}}
            className="font-medium text-brand-deep hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      {sentTo ? (
        <p role="status" className={authNoticeClass}>
          If {sentTo} has an account, a reset link is on its way. Open it in this browser.
        </p>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
          <div>
            <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-ink">
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={pending}
              aria-invalid={!!error}
              aria-describedby={error ? "reset-error" : undefined}
              className={authInputClass}
              placeholder="you@company.com"
            />
          </div>
          {error && (
            <p id="reset-error" role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <button type="submit" disabled={pending} className={authSubmitClass}>
            {pending ? "Sending…" : "Send reset link"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
