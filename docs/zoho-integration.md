# Zoho Books integration

How Settle Swiftly reads a customer's receivables from Zoho Books and posts payments back. Unlike
Tally, Zoho Books is a cloud API, so there is no connector and no gateway. The app holds an OAuth
refresh token per org and calls Zoho directly.

Built on `feat/tally-integration`. It reuses `record_source` (`zoho`) and `source` / `source_ref` on
accounts, invoices and payments.

## What it does

| Direction | What                                                                                                                           | Where                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| Zoho → us | Customers (contacts where `contact_type = customer`) → accounts, with terms, email, phone and contact person                   | `mapContacts`, `zoho_apply_batch` |
| Zoho → us | Invoices → invoices, in their own currency. Drafts skipped; void → void                                                        | `mapInvoices`, `zoho_apply_batch` |
| Zoho → us | What's settled on each invoice (total − balance: payments, credits applied, write-offs) → one payment row per invoice          | `app.zoho_resettle`               |
| Zoho → us | Invoices deleted in Zoho → voided here (weekly reconcile)                                                                      | `reconcileZoho`                   |
| us → Zoho | A payment recorded here, on a Zoho invoice, after an owner or admin approves → a Zoho customer payment applied to that invoice | `src/lib/zoho/writes.ts`          |

## Connecting

```
Settings → Connect Zoho Books → POST /api/v1/integrations/zoho/connect → {authorize_url}
  → accounts.zoho.com consent (scopes below, access_type=offline, prompt=consent)
  → GET /api/v1/integrations/zoho/callback?code&state&location&accounts-server
      state: single use, 10 min, same user and workspace that started it
      location + accounts-server must match our data-centre table (else refused)
      code exchanged at that data centre; tokens encrypted (AES-256-GCM, bound to org id)
      /organizations: one → chosen; several → Settings asks (GET/POST /api/v1/integrations/zoho/organizations)
  → 303 to /app/settings?integration=zoho&result=connected|choose_organization|denied|expired|…
```

**Scopes:** `ZohoBooks.settings.READ`, `contacts.READ`, `invoices.READ`, `customerpayments.READ`,
`customerpayments.CREATE`, `banking.READ`. This is deliberately not `fullaccess.all`.

**Data centres:** us, eu, in, au, jp, ca, sa and cn (`src/lib/zoho/datacenters.ts`). We only ever
call hosts from that table.

**Tokens:** refreshed when less than 5 minutes are left. Zoho allows about 10 refreshes per refresh
token per 10 minutes, so the access token is cached encrypted in `zoho_connections`.
`ZOHO_TOKEN_KEY` never reaches the database. Disconnecting revokes the refresh token at Zoho (best
effort) and wipes it here.

## A sync pass

`pg_cron` (`zoho-sync`, every 15 minutes at :07/:22/:37/:52) → `POST /api/v1/internal/zoho/sync` →
`syncConnection()` for each connected org:

1. **Lease.** `zoho_try_lock` stops the cron pass and "Sync now" running at once.
2. **Writes.** Approved payments are posted (at most 20). See _Write-back_.
3. **Pull.** For contacts, then invoices:
   - **First sync (backfill).** Every contact, then every **unpaid** invoice whatever its age, then
     **every invoice dated from 1 April of last financial year** (paid history, for payment
     behaviour). Each batch saves the page reached, so a pass that stops resumes there.
   - **After that.** `last_modified_time` ≥ cursor, `filter_by=Status.All`. After a complete read
     the cursor becomes _this pass's start − 5 minutes_, which covers clock skew and late commits.
     A quiet pass costs **2 API calls**.
4. **Apply.** Each page goes to `zoho_apply_batch` as it arrives. The apply is idempotent and the
   cursors only move forward.
5. **Reconcile, weekly.** Re-reads every invoice, as a safety net for changes the
   modified-since filter missed, then voids invoices we hold that Zoho no longer lists. It voids
   only after a complete read, and only up to 150 pages (30,000 invoices).

### Staying inside Zoho's limits

Zoho allows 100 requests a minute per organisation, and 1,000 (Free) to 10,000 (Premium and up)
a day. The client:

- spaces calls 1 s apart (60 a minute);
- makes at most 200 calls per pass;
- **stops when Zoho's `X-Rate-Limit-Remaining` drops under 200**, leaving the customer's other
  apps their share;
- retries a GET on 429 or 5xx twice, honouring `Retry-After`, and never retries a POST blind;
- treats Zoho's code 45 (daily limit) as "pause until tomorrow". Pauses are not errors: the run
  records `paused`, and the next pass continues.

Steady state is about 2 × 96 = 192 calls a day, plus the weekly reconcile (pages ÷ 200).

## Money: why "settled" and not each payment

Zoho's payment list carries no invoice allocations. Reading them means one call per payment, which
doesn't fit the daily limits. The invoice list already has `total` and `balance`, so we store
**settled = total − balance** per invoice in `app.zoho_invoice_settled`. A payment row
`<invoice_id>#settled` holds that amount, less the payments of ours that Zoho may already have:

- payments linked to a Zoho payment (`source_ref = 'payment:<id>'`);
- payments whose write is `unknown` (posted, outcome unclear).

Either way, **paid here = Zoho's total − balance**, so nothing is counted twice. Credits and
write-offs count as settled, because for collections they are. The cost: the activity timeline
shows "settled in Zoho" moving rather than each receipt with its date and reference.
`last_payment_date` gives the date. If per-payment detail matters later, add a capped
`/customerpayments/{id}` read for recent payments.

## Write-back

```
member:  POST /api/v1/integrations/zoho/writes {payment_id, payment_mode} → zoho_queue_payment → awaiting_approval
owner:   POST /api/v1/integrations/zoho/writes/{id}/approve → queued
pass:    mark unknown → POST /customerpayments {customer_id, invoice_id, amount, date, payment_mode,
         reference_number: SS-XXXXXXXXXXXX, account_id?} → confirmed (linked) | failed (Zoho's message)
         ambiguous (timeout/5xx) → look up reference_number at once → confirmed | still unknown
next:    unknown → look up reference first; post only if not found
```

Rules enforced in `zoho_queue_payment`:

- the invoice and its account must be from Zoho;
- the invoice must not be void;
- the payment must be in the organisation's base currency (no exchange rate held);
- a payment goes to Zoho once.

The payload comes from our records. The browser chooses only `payment_mode`. The deposit account
is an org setting (`PUT /api/v1/integrations/zoho/deposit-accounts`).

## Mapping rules

| Zoho                                                                 | Here                                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `contact_id`                                                         | `accounts.source_ref`                                                                                                          |
| `contact_name` (else `company_name`)                                 | account name. On first sync, linked to an existing account with the same normalised name                                       |
| `payment_terms` > 0                                                  | `term_days`                                                                                                                    |
| first contact (`first_name last_name`), `email`, `mobile` or `phone` | one P0 contact, only if the account has none. Email channel on only with an address                                            |
| `invoice_id`                                                         | `invoices.source_ref`. On first sync, linked to a manual invoice with the same account and number (Zoho's amount wins, logged) |
| `total`, `currency_code`, `date`, `due_date`                         | amount, currency, issue date, due date (`greatest(due, issue)`)                                                                |
| `status = draft`                                                     | skipped                                                                                                                        |
| `status = void`                                                      | void; un-voided in Zoho → reopened here                                                                                        |
| currency changed in Zoho                                             | skipped with a reason (our payments are in the old currency)                                                                   |

## What's verified, and what isn't

Verified here:

- `bun test src/lib/zoho`: 26 tests covering OAuth, token encryption, mapping, the client
  (throttle, budget, retries, 401 refresh), sync planning, reconcile and write-back.
- `scripts/db-local/zoho.test.sql`: permissions, token columns hidden from members, single-use
  state, organisation lock, lease, link/create, idempotent rerun, monotonic cursors, settled
  maths (including an `unknown` write that landed), void, disconnect.
- End to end: the real `zoho.server.ts` against a fake Zoho (accounts and Books) and the local
  database through PostgREST. It covers:
  - connect (wrong user, foreign accounts server, denied, single-use state);
  - 454-invoice backfill paused by the daily reserve and resumed;
  - a 2-call quiet pass;
  - a payment made in Zoho;
  - write-back with a hidden-success 502, found by reference with no double post;
  - token refresh;
  - a deletion voided at reconcile.

  The harness and its output are in the review zip.

**Not verified (check against a real Zoho Books organisation):**

1. Whether `filter_by=Status.Unpaid` includes overdue and partially paid invoices.
2. Whether **recording a payment or applying a credit updates the invoice's `last_modified_time`**.
   Everything incremental depends on this. The weekly reconcile is the fallback.
3. The `last_modified_time` filter's exact format and whether it is inclusive. We send
   `2026-12-04T10:00:00+0000`.
4. Contacts `filter_by=Status.All`, and `contact_type` in the list reply.
5. The key of the customer-payments list reply (`customerpayments` and `customer_payments` both
   handled), and the `reference_number` filter.
6. Whether `X-Rate-Limit-Remaining` is sent. Without it, the 200-call pass cap is the only brake.
7. `/bankaccounts?filter_by=Status.Active`.
8. Data centres beyond `.in` and `.com`, and the UK data centre (not in the table).

Start with a free Zoho Books organisation in the `.in` data centre. Create a server-based client
with Multi-DC on at api-console.zoho.in, and tick "Use the same OAuth credentials for all data
centers": the app holds one `ZOHO_CLIENT_SECRET`, and Zoho otherwise gives each region its own. Connect it to a preview deployment, and save real replies
over `src/lib/zoho/fixtures.ts`.

## Configuration

| Name                                   | What                                                                  |
| -------------------------------------- | --------------------------------------------------------------------- |
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` | Server-based client, Multi-DC on, same credentials for all regions    |
| `ZOHO_REDIRECT_URI`                    | `https://<app>/api/v1/integrations/zoho/callback`, registered exactly |
| `ZOHO_TOKEN_KEY`                       | `openssl rand -base64 32`. Rotating it disconnects everyone           |
