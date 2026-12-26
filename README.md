# Settle Swiftly

Invoicing and collections for small businesses: import invoices, and Settle
Swiftly chases the unpaid ones by email on a cadence you set, escalating in
tone, until they are paid. Live at https://settleswiftly.com.

## What is in the app

| Area            | Route                                                                     | What it does                                                                       |
| --------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Landing page    | `/`                                                                       | Marketing site, pricing, legal pages (`/terms`, `/privacy`, `/refund`)             |
| Auth            | `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/onboarding` | Email + password or Google; password reset by email; first workspace               |
| Dashboard       | `/app/dashboard`                                                          | Outstanding, aging, DSO, today's chase queue                                       |
| Accounts        | `/app/accounts`                                                           | Customers, their contacts (escalation tiers), invoices, payments, chasing settings |
| Invoices        | `/app/invoices`, `/app/add-entries`                                       | Invoice list; manual entry, CSV upload or paste                                    |
| Chasing         | `/app/chasing`                                                            | Queue to approve, cadences, per-account overrides, outbox                          |
| Payments        | `/app/payments`                                                           | Payments and allocation                                                            |
| Reports         | `/app/reports`                                                            | Weekly report (API not built yet: shows "coming soon")                             |
| Legal           | `/app/legal`                                                              | Escalate overdue invoices to an advocate; encrypted matter chat                    |
| Advocate portal | `/advocate`, `/invite/$token`                                             | Where an invited advocate works their matters                                      |
| Settings        | `/app/settings`                                                           | Organisation, team, send window (mostly read-only for now)                         |

**Stack:** TanStack Start (React, file routes, server functions) on Cloudflare,
Supabase (Postgres, Auth, RLS, Cron, Vault), Tailwind, React Query, zod.
Reminders go out through SMTP2GO's API; Supabase Auth emails go through
SMTP2GO's SMTP.

## Docs

| File                                                                                                       | Covers                                                                          |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`docs/environments.md`](docs/environments.md)                                                             | Dev vs production Supabase projects, branch flow, secrets                       |
| [`docs/auth-setup.md`](docs/auth-setup.md)                                                                 | Google sign-in, email + password, password reset, auth email templates and SMTP |
| [`docs/api-contract.md`](docs/api-contract.md)                                                             | `/api/v1` dashboard and chase endpoints                                         |
| [`docs/accounts-contract.md`](docs/accounts-contract.md), [`docs/accounts-spec.md`](docs/accounts-spec.md) | Accounts API and screens                                                        |
| [`docs/chasing-scheduler-spec.md`](docs/chasing-scheduler-spec.md)                                         | How reminders are planned and sent                                              |
| [`docs/dashboard-spec.md`](docs/dashboard-spec.md)                                                         | Dashboard figures                                                               |
| [`docs/legal-contract.md`](docs/legal-contract.md)                                                         | Legal escalation, matters, encryption                                           |
| [`docs/project-conventions.md`](docs/project-conventions.md)                                               | Code conventions and lint rules                                                 |
| [`docs/landing-page-prompt.md`](docs/landing-page-prompt.md)                                               | The original Lovable prompt, historical                                         |

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/047e873b-3c1b-400c-87c4-ce54dc278cf5).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Changes sync back into Lovable from whichever branch the project is connected to — point that at `develop` (Lovable project → GitHub settings) so editor changes land where the rest of the work is integrated. An editor change arrives as a push, so it runs the four push gates; `docstrings` runs on pull requests only.
- **Merge rule caveat**: the admin-only ruleset on `develop` and `main` (see [Who can merge](#who-can-merge)) also rejects pushes from the Lovable GitHub app. If editor changes stop syncing, add the app to the ruleset's bypass list.

## Development

Prefer working locally? You need [Bun](https://bun.sh). This repo installs, runs
and tests with Bun — `bun.lock` is the committed lockfile, so npm and yarn will
produce a tree CI does not check.

```sh
git clone https://github.com/sayan112207/settle_swiftly.git
cd settle_swiftly
bun install
cp .env.example .env   # fill in from your Supabase project dashboard
bun run dev
```

### Gates

```sh
bun run typecheck   # tsc --noEmit — type errors only
bun run lint        # eslint, incl. no-explicit-any as an error — see docs/project-conventions.md
bun test            # fixture invariants, e.g. aging buckets summing to total_outstanding
bun run build       # the only gate that exercises SSR bundling
bun run docstrings  # docstring coverage on the functions this change touches
```

CI does not run all five on every event. A **push** to `develop` or `main` runs
the first four. A **pull request** runs those four and `docstrings`, which needs
a base branch to diff against and so has nothing to measure on a bare push.

Run all five before opening a PR.

### Docstrings

`bun run docstrings` requires 80% docstring coverage across the functions a
change touches — not across the tree, which sits near 29% and would fail on
~168 pre-existing functions. Touching a function is when its documentation is
cheapest to write, and it is the only moment this gate asks for one.

It mirrors CodeRabbit's "Docstring Coverage" pre-merge check, so the number is
settled in a command you can run and debug rather than arriving as a review
comment after the PR is already open. `.coderabbit.yaml` pins the bot to the
same 80% as a non-blocking second opinion — two parsers occasionally disagree
on what counts as a function, and CI is the copy that decides.

A docstring is a `/** … */` block immediately above the declaration. A `//`
comment is a note to the next reader and does not count.

## Branching and releases

Two long-lived branches:

| Branch    | What it is                                                                 | What writes to it               |
| --------- | -------------------------------------------------------------------------- | ------------------------------- |
| `develop` | Default branch. Integration — every change lands and is tested here first. | Feature and fix PRs             |
| `main`    | Release branch. What has been tested together and shipped.                 | Nothing but a PR from `develop` |

GitHub has no native rule for a pull request's _source_ — branch protection
governs who may push and what must pass, not where a change came from — so the
`source branch` CI job fails any pull request into `main` that did not come from
`develop`.

**The job only blocks a merge once it is a required check.** A workflow reports;
branch protection is what enforces. On `main` that means, under Settings →
Branches:

- Require a pull request before merging, so nothing is pushed to `main` directly.
- Require the `source branch` and `typecheck · lint · test · build` checks to pass.
- Leave "require linear history" off — the release PR merges as a merge commit.
- Leave "require branches to be up to date" off, or every release will first
  demand a back-merge of `main` into `develop`.

A fork or a fresh clone has none of this until someone sets it. It is configured
on this repository.

### Who can merge

A repository ruleset, _Admin-only merge to develop and main_, restricts updates
to both branches. Repository admins (only `sayan112207`) are exempt, so their
merge button works normally. Everyone else, including collaborators with write
access, can push branches and open PRs but cannot merge them or push to
`develop` or `main`. The ruleset also blocks deleting or force-pushing either
branch. It lives under Settings → Rules → Rulesets.

### Day to day

Branch from `develop`, never from `main`:

```sh
git checkout develop && git pull
git checkout -b fix/some-thing

# work, then before opening the PR:
bun run typecheck && bun run lint && bun test && bun run build && bun run docstrings

git push -u origin fix/some-thing
gh pr create --base develop
```

`develop` is the default branch, so `gh pr create` and the GitHub UI target it
already. Feature PRs may be squash-merged — that rewrites nothing on `develop`,
it only appends.

### Shipping to main

When a batch on `develop` is ready:

```sh
gh pr create --base main --head develop --title "release: <what is in it>"
```

**Merge that PR with a merge commit — never squash, never rebase.** Squashing
rewrites the batch into a single new commit on `main`, so `main` and `develop`
stop sharing ancestry and every later release PR shows conflicts against changes
that are already in both branches. A merge commit keeps the two histories joined,
and it is also what keeps Lovable's project history intact.

### Rules that are not optional

- **Never rewrite published history.** No force-push, no rebase of anything
  already pushed. Lovable replays this repo's history into the editor and the
  project's history is lost when it is rewritten — see `AGENTS.md`.
- **Keep `develop` working.** Lovable syncs from the connected branch and opens
  the editor on whatever is there. A broken commit is a broken editor.
- **One branch per change.** `feat/…`, `fix/…`, `chore/…`, `docs/…`.
- **Open a PR, do not merge locally.** `git merge` into `develop` from your
  machine skips the review, and skips `docstrings` with it. CI still runs — the
  workflow triggers on pushes to `develop` — but it reports after the fact,
  on a branch everyone has already pulled, rather than before the merge.

## CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs typecheck, lint,
test and build on every PR into `develop` or `main`, and on every push to those
two branches. The push trigger is what lets a `develop` → `main` PR show a
status earned by the merge commit itself, rather than inferring it from the PRs
that fed into it.

On `main`, the `source branch` and `typecheck · lint · test · build` checks are
required, so a red run blocks the merge instead of merely reporting it. On
`develop` they report but do not block; the admin-only ruleset is what guards
it. CodeRabbit also reviews every PR; its check is not required.

## Scheduled jobs

Supabase Cron wakes the background work; the work itself runs in the app,
behind `/api/v1/internal/*`. The jobs are created by
[`20261101120000_cron_jobs.sql`](supabase/migrations/20261101120000_cron_jobs.sql),
and the schedule is fixed to India time
([spec §8](docs/chasing-scheduler-spec.md#8-the-daily-schedule)).

| Job                  | When (IST)         | Calls                              | Ships   |
| -------------------- | ------------------ | ---------------------------------- | ------- |
| `email-poll`         | every 15 min       | `POST /api/v1/internal/email/poll` | enabled |
| `chase-plan`         | 08:00 daily        | `POST /api/v1/internal/chase/plan` | **off** |
| `chase-send`         | hourly 09:00–19:00 | `POST /api/v1/internal/chase/send` | **off** |
| `cron-history-prune` | 08:47 daily        | — (trims `cron.job_run_details`)   | enabled |

The plan writes today's queue and sends nothing; the sends start at 09:00, or
when an account's own send window opens. A reminder that does not land is
retried each day for a week, and the user is told why if it never does. A
hard bounce is not retried — it raises an alert the same day.

### Setting up a project

The jobs authenticate with a shared secret: Vault holds the database's copy,
the app's host holds the app's copy, and the two must match. Neither copy goes
in a migration or in git.

```sh
openssl rand -hex 32   # the secret
```

1. Set it as `CRON_SECRET` in the app's host secrets (and in `.env` locally).
2. Store it, and the app's public origin, in Vault from the SQL editor:

   ```sql
   select vault.create_secret('<the secret>', 'cron_secret',
     'Bearer token Supabase Cron presents to /api/v1/internal/*');
   select vault.create_secret('https://<app host>', 'cron_app_url',
     'Origin the cron jobs post to');
   ```

Until both are stored, every run fails with `cron_not_configured` — on purpose.

3. Check the two copies match. The poll is safe to call at any time; `401`
   means the app holds a different secret from the one you just stored:

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
     -H "Authorization: Bearer <the secret>" https://<app host>/api/v1/internal/email/poll
   ```

Generate a fresh secret for each environment. One used for local testing is
not a production secret: it has sat in a shell, a `.env` file, and probably a
terminal scrollback.

To rotate, update both copies; the runs in between get a 401, and the next run
after that catches up, because every job is safe to repeat.

```sql
select vault.update_secret(
  (select id from vault.secrets where name = 'cron_secret'), '<new secret>');
```

### Is it working?

`cron.job_run_details` only records that a request was _queued_. Whether the
app answered is in `net._http_response`, which pg_net keeps for six hours.

```sql
select j.jobname, d.status, d.return_message, d.start_time
  from cron.job_run_details d join cron.job j using (jobid)
 order by d.start_time desc limit 20;

select id, status_code, timed_out, error_msg, left(content, 200), created
  from net._http_response order by created desc limit 20;
```

### Turning on the chase jobs

They ship disabled, because a job that mails customers on a loop is the one
failure here that cannot be undone.

Chasing is also opt-in per account. A new account starts with its cadence
set to _Don't chase_ and the reason _Not set up yet_, and so did every
existing account that was being chased when the opt-in shipped. An account
already stopped from Settings kept its own reason. The jobs skip every
stopped account, whatever the reason. A user turns one on from its Settings
tab by choosing the default or a custom cadence and saving, or with _Turn on
chasing_ in the header, once its invoices and contacts are in. An account
that is also paused is turned on with _Resume chasing_, which ends the pause
too: Settings is locked while it is paused. So enabling the jobs mails only
the accounts someone has switched on.

Run each job once by hand and read what it did before scheduling it:

1. Plan, which sends nothing:

   ```sh
   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app host>/api/v1/internal/chase/plan
   ```

2. Read the queue it wrote:

   ```sql
   select r.step, r.tone, i.invoice_number, c.name, c.email
     from reminders r
     join invoices i on i.id = r.invoice_id
     join reminder_recipients rr on rr.reminder_id = r.id
     join contacts c on c.id = rr.contact_id
    where r.scheduled_for = (now() at time zone 'Asia/Kolkata')::date
      and r.status in ('scheduled', 'failed');
   ```

3. Send it, between 09:00 and 19:00 IST:

   ```sh
   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app host>/api/v1/internal/chase/send
   ```

Both endpoints take an optional body, `{"account_ids": ["<uuid>", …]}` (up to
100), which limits the run to those accounts — to try one customer end to end
without mailing everyone else's. The cron jobs send `{}`, which covers every
account.

A first plan on imported invoices starts each one at the step matching its age,
so an invoice 45 days overdue gets a Firm reminder to the director straight
away. Read the queue before the first send.

Then:

```sql
select cron.alter_job(job_id := jobid, active := true)
  from cron.job where jobname in ('chase-plan', 'chase-send');
```

`active := false` turns them off again immediately.
