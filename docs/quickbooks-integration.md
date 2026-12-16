# QuickBooks Online integration

How Settle Swiftly reads a customer's receivables from QuickBooks Online and posts payments back.
It follows the Zoho Books integration closely: the app holds an OAuth refresh token per workspace
and calls Intuit's accounting API directly. There is no connector and no gateway.

Built on `feat/zoho-integration` (with the CodeRabbit fixes applied). It adds `quickbooks` to
`record_source` and reuses `source` / `source_ref` on accounts, invoices and payments.

## What it does

| Direction       | What                                                                                                                   | Where                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| QuickBooks → us | Active customers → accounts, with terms, email, phone and contact person. A sub-customer (job) is its own account      | `mapCustomers`, `quickbooks_apply_batch` |
| QuickBooks → us | Invoices → invoices, in their own currency. A voided invoice (QuickBooks zeroes it) → void                             | `mapInvoices`, `quickbooks_apply_batch`  |
| QuickBooks → us | What's settled on each invoice (TotalAmt − Balance: payments, credit memos, anything applied) → one payment row        | `app.quickbooks_resettle`                |
| QuickBooks → us | The newest payment date applied to each invoice → `last_paid_on`                                                       | `mapPaymentDates`                        |
| QuickBooks → us | Invoices deleted in QuickBooks → voided here (weekly reconcile)                                                        | `reconcileQuickBooks`                    |
| us → QuickBooks | A payment recorded here, on a QuickBooks invoice, after an owner or admin approves → a Payment applied to that invoice | `src/lib/quickbooks/writes.ts`           |

## Connecting

```
Settings → Connect QuickBooks → POST /api/v1/integrations/quickbooks/connect → {authorize_url}
  → appcenter.intuit.com consent (scope com.intuit.quickbooks.accounting)
  → GET /api/v1/integrations/quickbooks/callback?code&state&realmId
      state: single use, 10 min, same user and workspace that started it
      code exchanged at oauth.platform.intuit.com (Basic auth); tokens encrypted
        (AES-256-GCM, bound to the workspace id)
      realmId = the QuickBooks company. Reconnecting must pick the same company
        (else company_mismatch, and the new grant is revoked)
      CompanyInfo + Preferences read: name, home currency, multicurrency
  → 303 to /app/settings?integration=quickbooks&result=connected|denied|expired|company_mismatch|…
```

**Environments:** `QUICKBOOKS_ENVIRONMENT` is `sandbox` (default) or `production`. Each
connection stores the environment it was made in, and the app refuses to use a connection from the
other one, so a sandbox company is never called against the production host.

**Tokens:** access tokens last an hour and are refreshed with 5 minutes left. Intuit can return a
new refresh token on any refresh, and the old one stops working soon after, so the new pair is
stored with a compare-and-swap (`quickbooks_store_tokens`) before anything else. If two passes
refresh at once, the loser reads the winner's token. Refresh tokens last about 100 days of
inactivity; `refresh_expires_at` records when. `invalid_grant` means the owner has to connect
again. `QUICKBOOKS_TOKEN_KEY` never reaches the database. Disconnecting revokes the grant at Intuit
(best effort) and wipes it here.

## A sync pass

`pg_cron` (`quickbooks-sync`, every 15 minutes at :11/:26/:41/:56) →
`POST /api/v1/internal/quickbooks/sync` → `syncConnection()` for each connection in this
deployment's environment:

1. **Lease.** `quickbooks_try_lock` stops the cron pass and "Sync now" running at once.
2. **Writes.** Approved payments are posted (at most 20). See _Write-back_.
3. **Pull.** For customers, then invoices, then payments:
   - **First sync (backfill).** Every customer; every invoice with a balance, whatever its age;
     every invoice dated from 1 January last year (paid history); payments from the same date.
     Each batch saves the page reached, so a pass that stops resumes there.
   - **After that.** `MetaData.LastUpdatedTime >= cursor`. After a complete read the cursor
     becomes _this pass's start − 5 minutes_. A quiet pass costs **3 API calls**.
   - Payment terms are read once per pass, only when a customer uses a term we haven't seen.
4. **Apply.** Each page goes to `quickbooks_apply_batch` as it arrives. The apply is idempotent and
   the cursors only move forward.
5. **Reconcile, weekly.** Re-reads every invoice, then voids invoices we hold that QuickBooks no
   longer lists. It voids only after a complete read, only up to 100 pages (50,000 invoices), and
   not at all if any row came back without an id.

### Staying inside Intuit's limits

Intuit allows about 500 requests a minute per company and 10 concurrent requests. The client
spaces calls 250 ms apart, makes at most 300 calls per pass, retries a GET on 429 or 5xx twice
(honouring `Retry-After`), never retries a POST blind, and logs Intuit's `intuit_tid` with every
error so Intuit support can trace it.

## Money: why "settled" and not each payment

QuickBooks' invoice already has `TotalAmt` and `Balance`, so we store **settled = total − balance**
per invoice in `app.quickbooks_invoice_settled`, the same as Zoho. A payment row
`<invoice_id>#settled` holds that amount, less the payments of ours that QuickBooks may already
have (payments linked as `payment:<id>`, and writes whose outcome is `unknown`). So **paid here =
QuickBooks' total − balance**, and nothing is counted twice. Credit memos count as settled. The
payment pass only moves `last_paid_on`.

## Write-back

```
member:  POST /api/v1/integrations/quickbooks/writes {payment_id, payment_method_id} → awaiting_approval
owner:   POST /api/v1/integrations/quickbooks/writes/{id}/approve → queued
pass:    mark unknown → POST /payment?requestid=<write id> {CustomerRef, TotalAmt, TxnDate,
         PaymentRefNum: SS-XXXXXXXXXXXX, Line[LinkedTxn → invoice], PaymentMethodRef?,
         DepositToAccountRef?} → confirmed (linked) | failed (Intuit's message)
         ambiguous (timeout/5xx) → look for our reference at once → confirmed | still unknown
next:    unknown → look for the reference first; post only if not found
```

Two guards against a double post: Intuit's `requestid` (a repeat returns the first result), and our
reference in `PaymentRefNum`, looked up among the customer's payments on that date.

Rules enforced in `quickbooks_queue_payment`: the invoice and its account must be from QuickBooks;
the invoice must not be void; the payment must be in the company's home currency; a payment goes to
QuickBooks once. The payload comes from our records. The browser chooses only the payment method
(`GET /api/v1/integrations/quickbooks/payment-methods`). The deposit account is a workspace setting
(`GET`/`PUT /api/v1/integrations/quickbooks/deposit-accounts`: active Bank accounts and Undeposited
Funds in the home currency).

## Mapping rules

| QuickBooks                                                  | Here                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `Customer.Id`                                               | `accounts.source_ref`. On first sync, linked to an existing account with the same name  |
| `DisplayName`; a job's `FullyQualifiedName`                 | account name (`Parent:Job` for sub-customers)                                           |
| `Active = false`                                            | skipped                                                                                 |
| `SalesTermRef` → `Term.DueDays` > 0                         | `term_days`                                                                             |
| `GivenName FamilyName`, email, mobile or phone              | one P0 contact, only if the account has none                                            |
| `Invoice.Id`                                                | `invoices.source_ref`; manual invoice with the same account and number is linked        |
| `DocNumber` (blank → `QB-<Id>`)                             | invoice number                                                                          |
| `TotalAmt`, `CurrencyRef` (else home), `TxnDate`, `DueDate` | amount, currency, issue date, due date (`greatest(due, issue)`)                         |
| `TotalAmt = 0`                                              | void; if QuickBooks later shows an amount, reopened here (only if QuickBooks voided it) |

## What's verified, and what isn't

Verified here:

- `scripts/db-local/quickbooks.test.sql`: roles, token columns hidden from members, single-use
  state, company lock, token compare-and-swap, lease, link/create, idempotent rerun, monotonic
  cursors, void and un-void, write-back settled maths, reconcile, disconnect. Passes alongside the
  Tally and Zoho checks on a fresh local database.

Written but **not run** (the packages weren't installed where this was built):
`bun test src/lib/quickbooks`, typecheck, lint, build and the docstring check.

**Not verified against a real QuickBooks company:**

1. `WHERE Balance > '0'` and `ORDERBY Id` in queries.
2. The `MetaData.LastUpdatedTime` filter format (`2026-12-04T10:00:00+00:00`) and whether it is
   inclusive.
3. Whether applying a payment or credit memo updates the invoice's `LastUpdatedTime`. The weekly
   reconcile is the fallback.
4. That a voided invoice comes back with `TotalAmt = 0` (and a deleted one stops being listed).
5. `requestid` idempotency on `POST /payment`, and `PaymentRefNum` keeping our 15-character
   reference.
6. The `refresh_token` rotation timing.

Start with the sandbox company Intuit gives every developer account, connect it to a preview
deployment, and save real replies over `src/lib/quickbooks/fixtures.ts`.

## Configuration

| Name                                               | What                                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET` | The Intuit app's keys (Development keys for sandbox, Production keys for live companies)      |
| `QUICKBOOKS_ENVIRONMENT`                           | `sandbox` or `production`; must match the keys                                                |
| `QUICKBOOKS_REDIRECT_URI`                          | `https://<app>/api/v1/integrations/quickbooks/callback`, registered exactly in the Intuit app |
| `QUICKBOOKS_TOKEN_KEY`                             | `openssl rand -base64 32`. Rotating it disconnects everyone                                   |
