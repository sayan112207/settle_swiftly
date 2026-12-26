import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Eye, EyeOff } from "lucide-react";

import { getPublicEnv } from "@/lib/env.public";
import { signInWithGoogle } from "@/lib/services/auth.service";

type GoogleCredential = { credential: string };
type GoogleId = {
  initialize: (config: {
    client_id: string;
    nonce: string;
    callback: (response: GoogleCredential) => void;
  }) => void;
  renderButton: (parent: HTMLElement, options: Record<string, string | number>) => void;
};
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

let gsiScript: Promise<GoogleId> | undefined;

/** Loads Google Identity Services once per page, however many forms mount. */
function loadGoogleIdentity(): Promise<GoogleId> {
  gsiScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () =>
      window.google ? resolve(window.google.accounts.id) : reject(new Error("GSI missing"));
    script.onerror = () => {
      gsiScript = undefined; // let a remount retry after a network blip
      reject(new Error("GSI failed to load"));
    };
    document.head.appendChild(script);
  });
  return gsiScript;
}

/** Lowercase hex SHA-256 of a string: the nonce form Google signs into the ID token. */
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Google's own button. It has to be: the ID token only comes from a button
 * Google renders. Google gets the nonce's hash, the server gets the raw nonce.
 */
function GoogleButton({
  clientId,
  mode,
  onCredential,
  onLoadError,
}: {
  clientId: string;
  mode: Mode;
  onCredential: (credential: string, nonce: string) => void;
  onLoadError: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  // The button outlives renders; a ref keeps its callback on the latest props.
  const handlers = useRef({ onCredential, onLoadError });
  handlers.current = { onCredential, onLoadError };

  useEffect(() => {
    let cancelled = false;
    const nonce = crypto.randomUUID();
    Promise.all([loadGoogleIdentity(), sha256Hex(nonce)])
      .then(([id, hashedNonce]) => {
        const parent = container.current;
        if (cancelled || !parent) return;
        id.initialize({
          client_id: clientId,
          nonce: hashedNonce,
          callback: (response) => handlers.current.onCredential(response.credential, nonce),
        });
        id.renderButton(parent, {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "rectangular",
          logo_alignment: "center",
          text: mode === "sign-in" ? "continue_with" : "signup_with",
          width: Math.min(400, parent.offsetWidth),
        });
      })
      .catch(() => {
        if (!cancelled) handlers.current.onLoadError();
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, mode]);

  // Fixed height so the form doesn't jump when the button arrives.
  return <div ref={container} className="mt-6 flex h-11 w-full justify-center" />;
}

type Mode = "sign-in" | "sign-up";

type Props = {
  mode: Mode;
  /** Returns an error message, or null when the caller has already navigated. */
  onSubmit: (values: { email: string; password: string }) => Promise<string | null>;
  /** Rendered instead of the form once sign-up needs an email confirmation. */
  notice?: string | null;
  /** An advocate invite token: kept on the other-mode link and through Google. */
  invite?: string | undefined;
};

const copy = {
  "sign-in": {
    title: "Welcome back",
    subtitle: "Sign in to pick up where you left off.",
    submit: "Sign in",
    pending: "Signing in…",
    altPrompt: "New to Settle Swiftly?",
    altHref: "/signup",
    altLabel: "Create an account",
    autoComplete: "current-password",
  },
  "sign-up": {
    title: "Create your account",
    subtitle: "Start chasing invoices in a few minutes.",
    submit: "Create account",
    pending: "Creating your account…",
    altPrompt: "Already have an account?",
    altHref: "/login",
    altLabel: "Sign in",
    autoComplete: "new-password",
  },
} as const;

/** The shared sign-in / sign-up card: Google button, email and password fields, and the link to the other mode. */
export function AuthForm({ mode, onSubmit, notice, invite }: Props) {
  const t = copy[mode];
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const googleClientId = getPublicEnv().googleClientId;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending || googlePending) return;
    setError(null);
    setPending(true);
    try {
      const message = await onSubmit({ email, password });
      if (message) setError(message);
    } catch {
      setError("Couldn't reach the server. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function handleGoogle(credential: string, nonce: string) {
    if (googlePending || pending) return;
    setError(null);
    setGooglePending(true);
    try {
      const result = await signInWithGoogle({ data: { credential, nonce } });
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      // A session that expired never passed through sign-out, so the last
      // user's data may still be cached in this tab.
      queryClient.clear();
      // A lawyer from an invite link goes back to it. Otherwise /app decides
      // where they land — /onboarding, or /advocate for an advocate.
      if (invite) await navigate({ to: "/invite/$token", params: { token: invite } });
      else await navigate({ to: "/app" });
    } catch {
      setError("Couldn't reach the server. Please try again.");
    } finally {
      setGooglePending(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-page px-4 py-12">
      <div className="w-full max-w-[400px]">
        <Link
          to="/"
          className="mb-8 block text-center text-lg font-semibold tracking-tight text-ink"
        >
          Settle Swiftly
        </Link>

        <div className="rounded-[14px] border border-line bg-card p-7 shadow-sm">
          <h1 className="text-xl font-semibold tracking-tight text-ink">{t.title}</h1>
          <p className="mt-1.5 text-sm text-ink-secondary">{t.subtitle}</p>

          {notice ? (
            <p
              role="status"
              className="mt-6 rounded-[10px] border border-brand-line bg-brand-subtle px-4 py-3 text-sm text-brand-deep"
            >
              {notice}
            </p>
          ) : (
            <>
              {googleClientId && (
                <>
                  <GoogleButton
                    clientId={googleClientId}
                    mode={mode}
                    onCredential={handleGoogle}
                    onLoadError={() =>
                      setError(
                        "Couldn't load Google sign-in. Use your password, or reload to retry.",
                      )
                    }
                  />
                  {googlePending && (
                    <p role="status" className="mt-2 text-center text-sm text-ink-secondary">
                      Signing you in…
                    </p>
                  )}

                  <div className="my-6 flex items-center gap-3">
                    <span className="h-px flex-1 bg-line" />
                    <span className="text-xs uppercase tracking-wide text-ink-muted">or</span>
                    <span className="h-px flex-1 bg-line" />
                  </div>
                </>
              )}

              <form
                onSubmit={handleSubmit}
                noValidate
                className={googleClientId ? "space-y-4" : "mt-6 space-y-4"}
              >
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
                    aria-describedby={error ? "auth-error" : undefined}
                    className="w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus-visible:border-brand focus-visible:outline-none disabled:opacity-60"
                    placeholder="you@company.com"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <label htmlFor="password" className="block text-sm font-medium text-ink">
                      Password
                    </label>
                    {mode === "sign-in" && (
                      <Link
                        to="/forgot-password"
                        search={invite ? { invite } : {}}
                        className="text-sm font-medium text-brand-deep hover:underline"
                      >
                        Forgot password?
                      </Link>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={t.autoComplete}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={pending}
                      aria-invalid={!!error}
                      aria-describedby={error ? "auth-error" : undefined}
                      // extra right padding so the value never runs under the toggle
                      className="w-full rounded-[10px] border border-input bg-background py-2.5 pl-3.5 pr-11 text-sm text-ink focus-visible:border-brand focus-visible:outline-none disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      disabled={pending}
                      // The label carries the state, so screen readers announce
                      // the action rather than an unlabelled icon.
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      aria-pressed={showPassword}
                      title={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-[10px] text-ink-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {showPassword ? (
                        <EyeOff className="size-[18px]" aria-hidden="true" />
                      ) : (
                        <Eye className="size-[18px]" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {mode === "sign-up" && (
                    <p className="mt-1.5 text-xs text-ink-muted">At least 8 characters.</p>
                  )}
                </div>

                {error && (
                  <p id="auth-error" role="alert" className="text-sm text-danger">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={pending || googlePending}
                  className="w-full rounded-[10px] bg-brand px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {pending ? t.pending : t.submit}
                </button>
              </form>
            </>
          )}
        </div>

        <p className="mt-6 text-center text-sm text-ink-secondary">
          {t.altPrompt}{" "}
          <Link
            to={t.altHref}
            search={invite ? { invite } : {}}
            className="font-medium text-brand-deep hover:underline"
          >
            {t.altLabel}
          </Link>
        </p>
      </div>
    </main>
  );
}
