import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie, getRequestUrl, setCookie } from "@tanstack/react-start/server";
import { z } from "zod";

import { retryOnJwtSkew } from "@/lib/supabase/jwt-skew-retry";
import { getUserSupabase } from "@/lib/supabase/user-client.server";
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
} from "@/lib/schemas/auth.schema";

export type AuthedUser = {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
};

export type OrgSummary = { id: string; name: string; role: string };

export type AuthContext = {
  user: AuthedUser | null;
  orgs: OrgSummary[];
  /** Linked to an advocate profile: belongs in /advocate, never /onboarding. */
  isAdvocate: boolean;
};

/** Generic on purpose — never reveal whether an address has an account. */
const GENERIC_CREDENTIALS_ERROR = "That email and password combination didn't work.";

export type AuthResult =
  { status: "signed-in" } | { status: "confirm-email" } | { status: "error"; message: string };

/**
 * Who is signed in, and which orgs they belong to.
 *
 * Reads through the user-scoped client, so RLS decides what comes back — the
 * org list is whatever `org_members` will actually show this user, not a
 * hand-filtered query.
 */
export const getAuthContext = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthContext> => {
    const supabase = getUserSupabase();

    // getUser() revalidates the JWT with the auth server; getSession() would
    // trust a cookie the client controls.
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) return { user: null, orgs: [], isAdvocate: false };

    const authUser = userData.user;

    const loadProfileAndMemberships = () =>
      Promise.all([
        supabase
          .from("profiles")
          .select("display_name, avatar_url")
          .eq("id", authUser.id)
          .maybeSingle(),
        // RLS lets a member see every teammate's membership row, so without the
        // user_id filter an org comes back once per member, carrying their role.
        // RLS is still the security boundary; this only picks the caller's rows.
        // Oldest first: orgs[0] is the org the shell shows, and the dashboard
        // API resolves the same one.
        supabase
          .from("org_members")
          .select("role, orgs(id, name)")
          .eq("user_id", authUser.id)
          .order("created_at", { ascending: true }),
        // RLS shows a user only their own advocate_users row.
        supabase.from("advocate_users").select("user_id").eq("user_id", authUser.id).maybeSingle(),
      ]);

    // Retried once on PGRST303 (JWT issued at future): the membership query is
    // the first PostgREST call after an OAuth sign-in, where clock drift bites.
    const [{ data: profile }, { data: memberships, error: membershipsError }, advocateLink] =
      await retryOnJwtSkew(loadProfileAndMemberships, ([, m, a]) => m.error ?? a.error);

    // A failed query is not the same as "belongs to no orgs". Silently
    // returning an empty list would send an existing user to /onboarding and
    // invite them to create a second workspace. Fail loudly instead — the
    // route guard surfaces it rather than acting on a wrong answer.
    if (membershipsError) {
      console.error("[auth] could not load org memberships", membershipsError);
      throw new Error("Could not load your workspaces. Please try again.");
    }

    // Read as "not an advocate", a failed lookup would send an advocate to
    // /onboarding. Same reasoning as the memberships check above.
    if (advocateLink.error) {
      console.error("[auth] could not load advocate link", advocateLink.error);
      throw new Error("Could not load your account. Please try again.");
    }

    const orgs: OrgSummary[] = (memberships ?? []).flatMap((m) => {
      // The embedded relation is an object for a to-one join, but be defensive:
      // a null here means RLS hid the org row, and that is not an org we can show.
      const org = m.orgs as unknown as { id: string; name: string } | null;
      return org ? [{ id: org.id, name: org.name, role: m.role }] : [];
    });

    return {
      user: {
        id: authUser.id,
        email: authUser.email ?? null,
        displayName: profile?.display_name ?? "",
        avatarUrl: profile?.avatar_url ?? null,
      },
      orgs,
      isAdvocate: advocateLink.data !== null,
    };
  },
);

export const signUpWithPassword = createServerFn({ method: "POST" })
  .validator(signUpSchema)
  .handler(async ({ data }): Promise<AuthResult> => {
    const supabase = getUserSupabase();
    const { data: result, error } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
    });

    if (error) {
      // Log the provider's own wording; return only messages we have chosen.
      // Passing `error.message` straight through would surface internal auth
      // detail to anyone probing the form.
      console.error("[auth] sign-up failed", { code: error.code, message: error.message });

      // These two are safe to name and actionable — anything else is generic.
      // "over_email_send_rate_limit" in particular looks like an app bug when
      // reported as a generic failure, and the fix is a project setting.
      if (error.code === "over_email_send_rate_limit") {
        return {
          status: "error",
          message: "Too many sign-up emails just now. Please try again in a little while.",
        };
      }
      if (error.code === "email_address_invalid") {
        return { status: "error", message: "That email address isn't accepted." };
      }
      if (error.code === "weak_password") {
        return { status: "error", message: "Choose a stronger password." };
      }
      return { status: "error", message: "Couldn't create your account. Please try again." };
    }

    // With "Confirm email" enabled (the Supabase default) signUp returns a user
    // but no session — the account is not usable until the link is clicked.
    return result.session ? { status: "signed-in" } : { status: "confirm-email" };
  });

export const signInWithPassword = createServerFn({ method: "POST" })
  .validator(signInSchema)
  .handler(async ({ data }): Promise<AuthResult> => {
    const supabase = getUserSupabase();
    const { error } = await supabase.auth.signInWithPassword({
      email: data.email,
      password: data.password,
    });

    if (error) {
      // Keep the real reason in the server log — the client deliberately only
      // ever sees the generic message below, which makes misconfiguration
      // (rate limits, provider disabled) otherwise invisible to diagnose.
      console.error("[auth] sign-in failed", { code: error.code, message: error.message });

      // Supabase distinguishes "invalid credentials" from "email not confirmed".
      // The second is safe and actionable to surface; anything else collapses to
      // one generic message so the form cannot be used to enumerate accounts.
      if (error.code === "email_not_confirmed") {
        return {
          status: "error",
          message: "Confirm your email address first — check your inbox for the link.",
        };
      }
      return { status: "error", message: GENERIC_CREDENTIALS_ERROR };
    }

    return { status: "signed-in" };
  });

export const signOut = createServerFn({ method: "POST" }).handler(async () => {
  const supabase = getUserSupabase();
  await supabase.auth.signOut();
  return { ok: true as const };
});

/**
 * Signs in with the ID token Google's own button hands the browser.
 *
 * Google Identity Services runs on our origin, so the consent screen names
 * this app rather than the Supabase project domain, and there is no redirect
 * to come back from. `nonce` is the raw value; Google signed its SHA-256, and
 * Supabase checks the two match, so a token lifted from elsewhere is refused.
 */
export const signInWithGoogle = createServerFn({ method: "POST" })
  .validator(z.object({ credential: z.string().min(1), nonce: z.string().min(1) }))
  .handler(async ({ data }): Promise<AuthResult> => {
    const supabase = getUserSupabase();
    const { error } = await supabase.auth.signInWithIdToken({
      provider: "google",
      token: data.credential,
      nonce: data.nonce,
    });
    if (error) {
      console.error("[auth] google id token sign-in failed", {
        code: error.code,
        message: error.message,
      });
      return {
        status: "error",
        message: "We couldn't finish signing you in with Google. Please try again.",
      };
    }
    return { status: "signed-in" };
  });

/**
 * Emails a password-reset link that lands on `/reset-password`.
 *
 * Always says "sent". Supabase answers an unknown address with success but can
 * fail for a real one (per-user cooldown, delivery), so passing errors on would
 * tell the form who has an account. Failures go to the server log only. The redirect is built from the request origin;
 * Supabase only follows it if that origin is on the project's Redirect URLs.
 */
export const requestPasswordReset = createServerFn({ method: "POST" })
  .validator(forgotPasswordSchema)
  .handler(async ({ data }): Promise<{ status: "sent" }> => {
    const supabase = getUserSupabase();
    const { error } = await supabase.auth.resetPasswordForEmail(data.email, {
      redirectTo: `${getRequestUrl().origin}/reset-password`,
    });

    if (error) {
      console.error("[auth] password reset request failed", {
        code: error.code,
        message: error.message,
      });
    }
    return { status: "sent" };
  });

/**
 * Marks the session a reset link opened, so the form only serves that user and
 * not whoever else happens to be signed in. Holds `<user id>.<sha256 of the
 * code>`; httpOnly. The hash ties a replayed code to the reset it opened.
 */
const RESET_COOKIE = "ss_pw_reset";
const RESET_WINDOW_SECONDS = 15 * 60;

/** Hex SHA-256, so the cookie never holds the code itself. */
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The signed-in user's id when a reset link opened this session, otherwise
 * null. With `code`, only if that code is the one that opened it.
 */
async function resetAccount(
  supabase: ReturnType<typeof getUserSupabase>,
  code?: string,
): Promise<string | null> {
  const [marked, codeHash] = (getCookie(RESET_COOKIE) ?? "").split(".");
  if (!marked || !codeHash) return null;
  if (code !== undefined && (await sha256Hex(code)) !== codeHash) return null;
  const { data } = await supabase.auth.getUser();
  return data.user?.id === marked ? marked : null;
}

export type ResetStart = { status: "ready"; account: string } | { status: "expired" };

/**
 * Opens the reset form: trades the emailed `code` for a session, or, with no
 * code (the URL was already cleaned), accepts only the session that trade left.
 * A replayed code (reload before the URL was cleaned) falls back the same way,
 * but only to the reset that same code opened.
 *
 * PKCE on purpose: the link only works in the browser that asked for it, and
 * only the newest request's link (each request replaces the verifier cookie).
 * A `token_hash` link would work anywhere; we chose the extra binding.
 */
export const startPasswordReset = createServerFn({ method: "POST" })
  .validator(z.object({ code: z.string().min(1).optional() }))
  .handler(async ({ data }): Promise<ResetStart> => {
    const supabase = getUserSupabase();
    if (data.code) {
      const { data: exchanged, error } = await supabase.auth.exchangeCodeForSession(data.code);
      if (error) {
        console.error("[auth] password reset link refused", {
          code: error.code,
          message: error.message,
        });
        const account = await resetAccount(supabase, data.code);
        return account ? { status: "ready", account } : { status: "expired" };
      }
      setCookie(RESET_COOKIE, `${exchanged.user.id}.${await sha256Hex(data.code)}`, {
        httpOnly: true,
        secure: getRequestUrl().protocol === "https:",
        sameSite: "lax",
        path: "/",
        maxAge: RESET_WINDOW_SECONDS,
      });
      return { status: "ready", account: exchanged.user.id };
    }
    const account = await resetAccount(supabase);
    return account ? { status: "ready", account } : { status: "expired" };
  });

/**
 * Sets a new password for the account the reset page was opened for. Refused
 * when a later reset link in this browser switched the session to someone else.
 */
export const updatePassword = createServerFn({ method: "POST" })
  .validator(resetPasswordSchema)
  .handler(async ({ data }): Promise<AuthResult> => {
    const supabase = getUserSupabase();
    const account = await resetAccount(supabase);
    if (!account) {
      return { status: "error", message: "This reset link has expired. Request a new one." };
    }
    if (account !== data.account) {
      return {
        status: "error",
        message: "Another reset link was opened in this browser. Use that page instead.",
      };
    }
    const { error } = await supabase.auth.updateUser({ password: data.password });

    if (error) {
      console.error("[auth] password update failed", { code: error.code, message: error.message });
      if (error.code === "same_password") {
        return { status: "error", message: "Choose a password you haven't used here before." };
      }
      if (error.code === "weak_password") {
        return { status: "error", message: "Choose a stronger password." };
      }
      return { status: "error", message: "Couldn't update your password. Please try again." };
    }
    deleteCookie(RESET_COOKIE, { path: "/" });
    return { status: "signed-in" };
  });
