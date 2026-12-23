import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState, type FormEvent, type ReactNode } from "react";

import { PRODUCT_NAME } from "@/lib/brand";
import { formatLongDate } from "@/lib/format";
import { advocateProfileSchema, type AdvocateProfile } from "@/lib/schemas/advocate-invite";
import { acceptAdvocateInvite, getInviteStatus } from "@/lib/services/advocate-invite";
import { getAuthContext, signOut } from "@/lib/services/auth.service";
import { featureErrorMessage } from "@/lib/services/feature-api";

/**
 * Where a lawyer lands from an invite link (contract §8). Signed out, it sends
 * them to sign in or sign up and back here. Signed in, it collects their
 * details. The profile is saved inactive: businesses don't see them until we
 * have verified their enrolment.
 *
 * Outside /app and /advocate on purpose: the lawyer has neither an org nor an
 * advocate profile yet.
 */
export const Route = createFileRoute("/invite/$token")({
  head: () => ({ meta: [{ title: `Join as an advocate — ${PRODUCT_NAME}` }] }),
  beforeLoad: async () => {
    const ctx = await getAuthContext();
    return { user: ctx.user, hasOrg: ctx.orgs.length > 0, isAdvocate: ctx.isAdvocate };
  },
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useParams();
  const { user, hasOrg, isAdvocate } = Route.useRouteContext();
  const [done, setDone] = useState(false);
  const status = useQuery({
    queryKey: ["advocate-invite", token, user?.id ?? null],
    queryFn: () => getInviteStatus(token),
  });

  if (status.isPending) return <Card title="Checking your invite…" />;
  if (status.isError) {
    return (
      <Card title="Couldn't check this invite">
        <p>{featureErrorMessage(status.error, "Please reload the page to try again.")}</p>
      </Card>
    );
  }

  const invite = status.data;
  if (done || (invite.state === "used" && invite.used_by_caller)) return <Submitted />;
  if (invite.state === "not_found") {
    return (
      <Card title="This invite link isn't valid">
        <p>Check that you copied the whole link, or ask {PRODUCT_NAME} for a new one.</p>
      </Card>
    );
  }
  if (invite.state === "used") {
    return (
      <Card title="This invite link has already been used">
        <p>Each link works once. Ask {PRODUCT_NAME} for a new one if you need it.</p>
      </Card>
    );
  }
  if (invite.state === "expired") {
    return (
      <Card title="This invite link has expired">
        <p>Invite links work for 7 days. Ask {PRODUCT_NAME} for a new one.</p>
      </Card>
    );
  }

  const expires = invite.expires_at ? formatLongDate(invite.expires_at) : null;

  if (!user) {
    return (
      <Card title={`Join ${PRODUCT_NAME} as an advocate`}>
        <p>
          Businesses on {PRODUCT_NAME} send overdue-invoice matters to advocates they choose. Create
          a login, or sign in, then fill in your details. We verify your enrolment before businesses
          can choose you.
        </p>
        {invite.email ? (
          <p className="mt-3">
            Use <strong className="font-semibold text-ink">{invite.email}</strong>. This invite only
            works for that address.
          </p>
        ) : null}
        <div className="mt-6 flex flex-col gap-2">
          <Link to="/signup" search={{ invite: token }} className={PRIMARY}>
            Create a login
          </Link>
          <Link to="/login" search={{ invite: token }} className={SECONDARY}>
            I already have a login
          </Link>
        </div>
        {expires ? (
          <p className="mt-4 text-xs text-ink-muted">This link works until {expires}.</p>
        ) : null}
      </Card>
    );
  }

  if (isAdvocate) {
    return (
      <Card title="You already have an advocate profile">
        <p>This login is already set up as an advocate.</p>
        <Link to="/advocate" className={`${PRIMARY} mt-6`}>
          Go to the advocate portal
        </Link>
      </Card>
    );
  }

  const wrongEmail = invite.email !== null && invite.email !== (user.email ?? "").toLowerCase();
  if (hasOrg || wrongEmail) {
    return (
      <Card title="Use a different login">
        <p>
          {hasOrg
            ? "This login belongs to a business workspace, and an advocate profile needs its own login."
            : `This invite is for ${invite.email}, but you're signed in as ${user.email ?? "another account"}.`}{" "}
          Sign out, then open this link again.
        </p>
        <SignOutButton />
      </Card>
    );
  }

  return <ProfileForm token={token} expires={expires} onDone={() => setDone(true)} />;
}

const PRIMARY =
  "block w-full rounded-[10px] bg-brand px-4 py-3 text-center text-sm font-semibold text-white transition-colors hover:bg-brand-deep disabled:cursor-not-allowed disabled:opacity-70";
const SECONDARY =
  "block w-full rounded-[10px] border border-line bg-card px-4 py-3 text-center text-sm font-semibold text-ink transition-colors hover:bg-page";
const INPUT =
  "w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus-visible:border-brand focus-visible:outline-none disabled:opacity-60";

/** The centred card every state of this page uses. */
function Card({
  title,
  children,
  wide = false,
}: {
  title: string;
  children?: ReactNode;
  wide?: boolean;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-page px-4 py-12">
      <div className={wide ? "w-full max-w-[560px]" : "w-full max-w-[440px]"}>
        <p className="mb-4 text-center text-sm font-semibold text-ink">{PRODUCT_NAME}</p>
        <div className="rounded-[14px] border border-line bg-card p-7 shadow-sm">
          <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
          {children ? <div className="mt-1.5 text-sm text-ink-secondary">{children}</div> : null}
        </div>
      </div>
    </main>
  );
}

/** Signs out and reloads, so the page asks for a login again. */
function SignOutButton() {
  const router = useRouter();
  const out = useMutation({
    mutationFn: () => signOut(),
    onSuccess: () => router.invalidate(),
  });
  return (
    <button
      type="button"
      onClick={() => out.mutate()}
      disabled={out.isPending}
      className={`${SECONDARY} mt-6`}
    >
      {out.isPending ? "Signing out…" : "Sign out"}
    </button>
  );
}

/** Shown once the profile is saved. */
function Submitted() {
  return (
    <Card title="Thanks. Your details are with us">
      <p>
        We'll check your enrolment with the Bar Council and get in touch. Businesses can choose you
        once that's done. Until then, your advocate portal stays empty.
      </p>
      <Link to="/advocate" className={`${PRIMARY} mt-6`}>
        Go to the advocate portal
      </Link>
    </Card>
  );
}

type Fields = Record<
  | "name"
  | "enrolment_number"
  | "practice"
  | "location"
  | "jurisdiction"
  | "notice_fee"
  | "responds_in_days"
  | "languages"
  | "facts"
  | "note",
  string
>;

const EMPTY: Fields = {
  name: "",
  enrolment_number: "",
  practice: "",
  location: "",
  jurisdiction: "",
  notice_fee: "",
  responds_in_days: "2",
  languages: "English",
  facts: "",
  note: "",
};

/** Form text to the API shape. Blank numbers become NaN so zod names the field. */
function toProfile(f: Fields): unknown {
  const number = (v: string) => (v.trim() === "" ? Number.NaN : Number(v.replace(/,/g, "")));
  return {
    name: f.name,
    enrolment_number: f.enrolment_number,
    practice: f.practice,
    location: f.location,
    jurisdiction: f.jurisdiction,
    notice_fee: number(f.notice_fee),
    responds_in_days: number(f.responds_in_days),
    languages: f.languages
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    facts: f.facts
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
    note: f.note,
  };
}

/** The lawyer's details. Checked here and again on the server. */
function ProfileForm({
  token,
  expires,
  onDone,
}: {
  token: string;
  expires: string | null;
  onDone: () => void;
}) {
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (profile: AdvocateProfile) => acceptAdvocateInvite(token, profile),
    onSuccess: onDone,
    onError: (e) =>
      setError(featureErrorMessage(e, "Couldn't save your details. Please try again.")),
  });

  /** Binds one input to its field. */
  const bind = (key: keyof Fields) => ({
    id: `f-${key}`,
    value: fields[key],
    disabled: save.isPending,
    onChange: (e: { target: { value: string } }) => setFields({ ...fields, [key]: e.target.value }),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = advocateProfileSchema.safeParse(toProfile(fields));
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your details and try again.");
      return;
    }
    if (!confirmed) {
      setError("Confirm that these details are accurate.");
      return;
    }
    setError(null);
    save.mutate(parsed.data);
  }

  return (
    <Card title="Your advocate profile" wide>
      <p>
        Businesses see these details when they choose an advocate, listed alphabetically. Keep them
        factual: Bar Council rules don't allow advertising.
      </p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        <Field label="Full name" hint="As on the Bar Council roll." htmlFor="f-name">
          <input {...bind("name")} autoComplete="name" className={INPUT} />
        </Field>
        <Field
          label="Enrolment number"
          hint="For example KAR/1234/2015."
          htmlFor="f-enrolment_number"
        >
          <input {...bind("enrolment_number")} className={INPUT} />
        </Field>
        <Field
          label="Practice"
          hint="Your main area and experience, e.g. Commercial recovery · 10 years."
          htmlFor="f-practice"
        >
          <input {...bind("practice")} className={INPUT} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="City and courts"
            hint="e.g. Bengaluru · City Civil Court."
            htmlFor="f-location"
          >
            <input {...bind("location")} className={INPUT} />
          </Field>
          <Field
            label="Jurisdiction"
            hint="Where you take matters, e.g. Karnataka."
            htmlFor="f-jurisdiction"
          >
            <input {...bind("jurisdiction")} className={INPUT} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Fee for a legal notice (₹)"
            hint="Shown to businesses before they choose."
            htmlFor="f-notice_fee"
          >
            <input {...bind("notice_fee")} inputMode="decimal" className={INPUT} />
          </Field>
          <Field label="Usually respond within (days)" htmlFor="f-responds_in_days">
            <input {...bind("responds_in_days")} inputMode="numeric" className={INPUT} />
          </Field>
        </div>
        <Field label="Languages" hint="Separate with commas." htmlFor="f-languages">
          <input {...bind("languages")} className={INPUT} />
        </Field>
        <Field
          label="Qualifications (optional)"
          hint="One per line, up to 5. e.g. B.A. LL.B. (Hons.), NLSIU, 2015."
          htmlFor="f-facts"
        >
          <textarea {...bind("facts")} rows={3} className={INPUT} />
        </Field>
        <Field
          label="Note to businesses"
          hint="One or two factual sentences, e.g. the kinds of matters you take."
          htmlFor="f-note"
        >
          <textarea {...bind("note")} rows={2} className={INPUT} />
        </Field>

        <label className="flex items-start gap-2.5 text-sm text-ink">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            disabled={save.isPending}
            className="mt-0.5 size-4"
          />
          <span>I'm enrolled with a State Bar Council and these details are accurate.</span>
        </label>

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}

        <button type="submit" disabled={save.isPending} className={PRIMARY}>
          {save.isPending ? "Saving…" : "Submit for review"}
        </button>
        {expires ? (
          <p className="text-xs text-ink-muted">This link works until {expires}.</p>
        ) : null}
      </form>
    </Card>
  );
}

/** A labelled form row with an optional hint. */
function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-ink">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-xs text-ink-muted">{hint}</p> : null}
    </div>
  );
}
