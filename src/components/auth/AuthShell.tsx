import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

/** The centred brand-and-card frame the password reset pages share with AuthForm. */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
          <p className="mt-1.5 text-sm text-ink-secondary">{subtitle}</p>
          {children}
        </div>
        {footer && <p className="mt-6 text-center text-sm text-ink-secondary">{footer}</p>}
      </div>
    </main>
  );
}

/** Same input styling as AuthForm's fields. */
export const authInputClass =
  "w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus-visible:border-brand focus-visible:outline-none disabled:opacity-60";

/** Same primary button styling as AuthForm's submit. */
export const authSubmitClass =
  "w-full rounded-[10px] bg-brand px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-70";

/** Same success notice styling as AuthForm's confirm-email notice. */
export const authNoticeClass =
  "mt-6 rounded-[10px] border border-brand-line bg-brand-subtle px-4 py-3 text-sm text-brand-deep";
