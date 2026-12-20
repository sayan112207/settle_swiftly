# Payments: gateway integration and reconciliation — design spec

Status: **design only**. No code, no migrations. Written against `develop` at `3c25b26` and PR #61
(Tally integration, still open). Every claim about the repo below was checked in the files named.
Every claim about Razorpay is marked **verify in docs** with the page to check; nothing here should
be read as a statement of the gateway's real API.

Related: issue #35 (payments backend), #36 (shared CSV and money helpers), #63 (contact encryption
and raw provider events), PR #61 (`docs/tally-integration.md`).

---

## Summary

**Goal.** Let an organisation get paid through a gateway (Razorpay assumed) and have every rupee
that arrives land on the right invoice, or in a queue where a person can fix it. Matching is
conservative: only our own reference, or an exact amount that points at exactly one invoice, is
applied automatically.

**How it works, in five lines.**
1. Each organisation connects **its own** Razorpay account; money settles to it, never through us.
2. Two ways to be paid: a **payment link per invoice** and a **virtual bank account per client**.
3. A signed webhook (verified on the raw body, deduplicated by event id) stores a small
   allow-listed record of the money: no payer personal data, no raw body.
4. A matcher sorts each record into **Confident** (applied automatically, can be undone),
   **Needs review** (a person confirms) or **Unmatched** (a person picks the invoice).
5. Applied money becomes ordinary `payments` rows. Nothing reaches Tally without the existing
   approval step from PR #61.

**Biggest changes to what exists.** `payments` gains `tds_amount` and a link to the money event, and
loses open write access for members (writes go through role-checked functions). Every place that
sums paid amounts must count `amount + tds_amount`.

**Biggest risks.** (a) The TDS meaning is undecided, and the schema depends on it. (b) A bookkeeper
entering the same receipt in Tally by hand would double count unless `tally_apply_batch` links it
(phase 7). (c) Razorpay behaviour is unverified; nothing here is a statement of its real API.

**Phases (one PR each).** 1 money model and manual flow, 2 money events and matcher, 3 connection
and webhook, 4 payment links, 5 virtual accounts, 6 refunds and reconciliation poll, 7 Tally
interplay. Phases 1 and 2 are useful even if no gateway is ever connected.

### Open questions: owner and what each blocks

Owners are **proposed** (Sayan, Shubham, Ansh, or an accountant to be consulted); change them in
review. Full wording of each question is in section 9.

| # | Question | Proposed owner | Blocks |
| --- | --- | --- | --- |
| Q1 | TDS meaning: is the receipt net of TDS, on gross or pre-GST value, and does TDS arrive later (26AS)? | Accountant (Shubham to decide the product rule) | **Phase 1** (schema) |
| Q2 | Gateway and account: Razorpay? Each organisation's own account, or one platform account? Who creates the sandbox? | Sayan | **Phase 3** |
| Q3 | Legal/compliance: does the per-organisation model avoid payment-aggregator rules? VA KYC? Terms on fees and disputes? | Sayan (with legal) | **Phase 4** going live (sandbox work in 3 can proceed) |
| Q4 | Who holds the keys: Supabase Vault or app-level key; who may add or rotate; ties to #63 | Sayan | **Phase 3** |
| Q5 | Record the provider's fee and tax (informational, never netted from the invoice)? Show it? | Shubham | **Phase 3** (columns) |
| Q6 | Who may apply, dismiss and reverse: owner/admin only, or any member? Auto-apply switchable per organisation? | Shubham | **Phase 2** |
| Q7 | Remitter note: keep up to 140 characters, for how long, and mention it in the privacy text? | Sayan | **Phase 5** (virtual accounts; privacy text before go-live) |
| Q8 | Money kept "on account": netted against balances or display-only? | Ansh | **Phase 2** |
| Q9 | Do we ever issue refunds from the app, or only record ones made in the provider dashboard? | Shubham | **Phase 6** |
| Q10 | Currency: INR only, with foreign-currency money sent to Unmatched? | Ansh | **Phase 2** (matcher rule R0) |

### Phases that depend on PR #61 (Tally)

PR #61 is **still open** and may change before it merges. Every statement about its objects
(`tally_queue_receipt`, `tally_approve_write`, `tally_apply_batch`, `tally_writes`, the
`payments.source` / `source_ref` columns, the one-write-in-flight index, INR-only posting) was read
from the PR's diff, not from `develop`. Therefore:

- **Phase 7** cannot start until #61 has merged, and is written against whatever merged.
- **Phases 1 and 2** touch `payments` (new column, relaxed amount check, locked-down RLS, a new
  insert path). They do not need #61, but they **must be re-checked when #61 merges** for: the
  `payments` columns and indexes it adds; `tally_queue_receipt` reading `payments.amount` (with
  `tds_amount` it must still post the **cash** amount, and how TDS appears in the Tally receipt is
  a Tally decision); `tally_apply_batch` updating `amount` on Tally-sourced payments; and the
  migration timestamp order (ours must sort after `20261204120000`).
- **Phases 3 to 6** do not call Tally, but inherit the section 5 rules. Re-check section 5 against
  the merged code before the first of them is built, and again before phase 7.
- If #61 changes shape before merging, only sections 3.5 and 5 and phase 7 need rewriting.

---

## 0. What exists today (verified)

- `public.payments` (`20260816120400_invoices_payments.sql`): `id, org_id, invoice_id NOT NULL,
  amount numeric(15,2) > 0, currency, paid_on date, method, reference, created_at`. Composite FK
  `(invoice_id, org_id, currency)` → `invoices`, so a payment can never be in another currency or
  org than its invoice. Several rows per invoice are allowed. Nothing for a gateway id, status, fee
  or raw event, and no place for money that matches no invoice.
- Invoice status (`partially_paid`, `paid`) is **derived**, not maintained by a trigger. Paid amount
  is summed in **six places** (plus the selects that feed them): the view `v_invoice_aging` (defined in `20260816120600_views.sql:32`
  and **re-created in `20260816140000_review_hardening.sql:155`, which is the live one**;
  `v_account_balances` reads it), the broken-promise function in
  `20260919120000_dashboard_api.sql:149`, `book.server.ts:197` (feeds the dashboard, accounts and
  chase scheduler), `accounts-api.server.ts:562`, and `invoices.ts:165`, which does it in **float
  rupees** (issue #36). Every one of these changes if TDS counts toward settlement. They are all
  listed with file, line and change in **table 3.5-A**.
- RLS on `payments` is `payments_rw_member`: **any org member can insert, update and delete**. No
  client code writes payments today, but nothing in the database stops it. Section 3.5 closes this.
  **Writer audit on `develop` at `3c25b26`: there are no writers to `public.payments`** from the
  user's Supabase client, from server code (`src/lib/services`, `src/routes/api`, invoice import,
  add-entries), from any RPC, or from any migration. The only `.from("payments")` calls are selects
  (`accounts-api.server.ts`, `invoices.ts`), plus a read embed in `book.server.ts`. Invoice import
  inserts into `invoices` only. Because the browser holds a user JWT, the open policy is still a
  hole even though no code uses it. PR #61 adds the first writer (`tally_apply_batch`, security
  definer, run by the service-role sync).
- Payments page: the Confident / Needs review / Unmatched tabs exist as
  `PaymentTriageTabs.tsx`, show no counts, and a click shows a "Coming soon" message. Apply,
  reverse, dismiss and split are disabled "Coming soon" (issue #35).
- TDS: `accounts.tds_section` (`194C|194J|194H|194I|None`) and `accounts.tds_rate numeric(5,2)`
  exist (`20260920120000_accounts_api.sql`). The UI allocation modal (`useAllocationState.ts`)
  currently **subtracts** TDS from the received amount, which issue #35 calls out as probably wrong.
- Money: the DB uses `numeric(15,2)`. App code uses `BigInt` paise (`useAllocationState.ts`,
  `format.ts`) and passes money across APIs as decimal strings. `docs/api-contract.md` is a
  dashboard spec written for a different stack and schema (it says `payments` is out of scope and
  uses Python); it is **stale for payments** and this spec does not follow it.
- Webhooks: none exist. Email events are polled (`email-ingest.server.ts`) into `email_callbacks`,
  deduped by a unique index and re-read with an overlap window. This spec reuses that idea as a
  safety net (section 2.6).
- Roles: `app.is_org_member(org)` and `app.has_org_role(org, roles[])`. Audit: every table gets
  `app.tg_audit()`.

### PR #61 facts this spec depends on

- Adds `payments.source` / `source_ref` (`record_source` enum: `manual|import|tally|zoho`) with
  `payments_org_source_ref_uniq`.
- Payments are posted to Tally by `tally_queue_receipt(payment, deposit_ledger)` → row in
  `tally_writes` with status `awaiting_approval`; an owner/admin calls `tally_approve_write`; the
  next sync posts it. The receipt is tagged with a marker UUID so when Tally's receipt comes back
  it **links** to our payment instead of creating a second one.
- `tally_queue_receipt` refuses: payments already `source = 'tally'`, invoices/accounts not from
  Tally, non-INR, no connection, and a payment that already has a live write. It uses `auth.uid()`
  and a user-chosen deposit ledger, so a webhook (service role, no user) cannot call it as is.
- At most one write per invoice in flight (`tally_writes_one_in_flight_per_invoice`).
- `tally_apply_batch` creates a `payments` row from every Tally receipt it can match **by invoice
  number**, unless the receipt carries one of our markers. This is the clash described in section 5.

---

## 1. Gateway choice and the adapter

**Assumption (change on request): Razorpay, India, INR.** Each organisation uses **its own Razorpay
account**; money settles to the organisation, not to us. We never hold funds. This keeps us out of
payment-aggregator territory (open question Q3 asks legal to confirm).

### 1.1 Provider-agnostic adapter

One small interface per provider, in `src/lib/payments/providers/<name>.ts`. The rest of the app
only sees normalised types. The adapter does five things:

1. `verifyWebhook(rawBody, headers, secret)` → boolean. Constant-time. Never parses first.
2. `parseEvent(rawBody)` → a **normalised, allow-listed** `MoneyFact` (section 2.4) or `ignored`.
3. `createPaymentLink(invoice facts)` → provider link id, short URL.
4. `createVirtualAccount(account facts)` → provider VA id, account number, IFSC (display only).
5. `listPayments(since)` / `listVirtualAccountCredits(since)` for the reconciliation poll (2.6).

Adding a gateway means one new adapter plus fixtures. Matching, storage and UI never mention
Razorpay.

### 1.2 What each flow needs

| Flow | Needs from the gateway | Needs from us | Notes |
| --- | --- | --- | --- |
| **Payment link per invoice** | Create-link API; link status; a way to pass our reference back (a reference/notes field); partial-payment option; expiry | `payment_links` row per invoice; invoice id as the reference; link URL in reminder emails (separate PR) | Verify: whether a link can accept partial payments, how many payments one link can receive, the reference field's length and uniqueness rules. |
| **Virtual account per client (VAN)** | Create-VA API; credit events carrying the VA id, amount, bank reference (UTR), remitter note; closing a VA | `client_virtual_accounts` row per account; VA number shown on the account page and in reminders | Verify: product name and KYC/enablement (Razorpay "Smart Collect"), per-account fees, whether `amount` expectations can be enforced, behaviour of NEFT/RTGS/IMPS/UPI credits, closing semantics. |
| **Webhooks** | Signed events, retry policy, a unique event id, event types for payment captured/failed, link paid, VA credited, refund, dispute | One endpoint per connection; per-connection webhook secret | Verify everything in 2.1 to 2.3. |

**Docs to check (Razorpay):** Webhooks (validate and test webhooks, event list, retries, event id
header); Payment Links API (create, partial payments, notes/reference, events); Smart Collect /
Virtual Accounts (create, close, payment events, UTR fields); Refunds API and `refund.*` events;
Disputes/chargebacks events; API authentication (key id and secret, test vs live); Settlements (for
fee and settlement timing). Do not code any field name before reading these pages.

---

## 2. Webhook handling

### 2.1 Endpoint and tenancy

`POST /api/v1/webhooks/payments/{connectionId}`. `connectionId` is the UUID of a row in
`gateway_connections`. The **org comes from that row, never from the payload.** The route uses the
service-role client (there is no user), so tenancy is enforced in code and by composite foreign keys
(section 3.6), not by RLS. This is the one place the "never use service role for a user-facing read"
rule does not apply; the endpoint reads nothing for a user.

Unknown, revoked or malformed `connectionId` returns the **same 401** as a bad signature, so ids
cannot be probed.

### 2.2 Signature, on the raw body

1. Read the body as a string with `request.text()` **before any JSON parsing** (verify in TanStack
   Start that no middleware has consumed or re-serialised it). Reject over 256 KB with 413.
2. Load the connection's webhook secret (section 3.1).
3. Verify with the adapter: HMAC over the exact raw bytes, constant-time comparison
   (`crypto.subtle.verify` on an HMAC key, not string `===`). **Verify in docs:** Razorpay's header
   name, algorithm and encoding. Do not assume it signs a timestamp; if it does not, replay defence
   is idempotency (2.3), not a time window.
4. Only after success, `JSON.parse`. A body that was re-serialised (whitespace or key order changed)
   must fail verification; there is a test for it.
5. Never log the body, signature or secret. Log connection id, provider event id, outcome.

### 2.3 Idempotency and safe retries

Two independent layers, because gateways can send **different events for the same money**
(for example a payment event and a link-paid event, **verify in docs**).

1. **Delivery layer.** `gateway_events` has a unique index on `(connection_id, provider_event_id)`.
   **Verify in docs:** where Razorpay puts the unique event id (header or body) and whether a retry
   reuses it. If it does not reuse it, fall back to a hash of the raw body as the key.
2. **Money layer.** `money_events` has a unique index on `(connection_id, kind, provider_object_id)`
   (payment id, VA credit id, refund id). A second event about the same payment updates the existing
   row forward only (for example authorised to captured, if that distinction exists; verify) and
   never creates a second payment.

Handler flow, all inside one SQL function `money_event_ingest(connection, event_id, facts)` called
once, so PostgREST's per-call transaction does not split it:

1. Insert the delivery row. On conflict, return `duplicate` and respond **200**.
2. Upsert the money row from the allow-listed facts.
3. Commit, respond **200**.
4. Matching and applying happen **after** the response, in a second step (`match_money_event`),
   triggered inline best-effort and always re-triggered by a sweeper (2.6). A matching failure never
   makes the webhook fail, because failing it only makes the provider retry events we already
   stored.

Response codes: 200 stored or duplicate or deliberately ignored event type; 401 bad signature or
unknown connection; 413 too large; 400 unparseable after a valid signature (we store a delivery row
with outcome `invalid` so it is visible); 5xx **only** if we could not store, so the provider
retries. Retry behaviour and the retry window are **verify in docs**.

### 2.4 What we store of the provider event

Principle: **allow-list, not blocklist.** The adapter extracts only these facts. The raw body is
**not stored** (this closes the "raw provider events stored whole" gap tracked in #63). `gateway_events`
keeps the body's SHA-256 so a disputed event can be matched to what the provider sends later.

Stored: provider event id; event type; provider object id; kind; `amount_paise bigint` (integer from
the provider, rejected if not a safe integer); currency; method category (`upi`, `netbanking`,
`card`, `bank_transfer`, as a plain text label); bank reference / UTR; fee and fee tax in paise if
provided; occurred-at timestamp; **our own** reference (invoice id from a link, VA id from a credit);
for bank transfers, the remitter note truncated to 140 characters (needed to find an invoice number;
see Q7).

Not stored: payer name, email, phone, VPA/UPI id, card details or fingerprint, bank account numbers,
IP, browser/device data, address, anything under provider "notes" that we did not write ourselves.
We match on **our** reference and the client's VA, so none of it is needed.

### 2.5 Provider-side data quality

- Amounts: the adapter returns integer **paise** (verify the unit in docs). The app handles them as
  `bigint`; across JSON they travel as strings. Convert to `numeric(15,2)` only inside SQL as
  `paise::numeric / 100`, which is exact. Never `Number` arithmetic on money.
- `paid_on` is a `date` computed in the **org's timezone** from the occurred-at timestamp (same rule
  as due dates). A UTC date would put late-evening IST payments on the wrong day.
- Currency must be `^[A-Z]{3}$` (same check as `payments`). Non-INR events are stored and routed to
  Unmatched with reason `currency_not_supported`.

### 2.6 Reconciliation poll and sweeper (safety net)

- **Sweeper** (`pg_cron`, every 5 min, same pattern as `tally-sync`): re-run matching for
  `money_events` still `pending` after 1 minute, and re-try `parent_missing` refunds.
- **Poll** (daily, and on demand): for each live connection, list payments and VA credits since a
  cursor with an overlap window, feed them through the same `money_event_ingest`. The unique indexes
  throw repeats away, exactly like `email_callbacks`. This catches webhooks that never arrived (our
  downtime, provider outage, retry window exhausted). **Verify in docs:** the list endpoints,
  pagination and rate limits.

---

## 3. Data model

New tables are `public`, RLS enabled, `app.tg_audit()` on each, `updated_at` via
`app.tg_touch_updated_at()`. Each has a composite `(id, org_id)` unique key so other tables can
reference it with `org_id` and make cross-org links impossible.

### 3.1 `gateway_connections`

`id`; `org_id`; `provider` (`razorpay`); `mode` (`test|live`); `key_id` (the provider's public
identifier); `secret_ref` and `webhook_secret_ref` (references to Vault, **not** the secrets);
`status` (`active|revoked`); `created_by`; `created_at`; `revoked_at`.
Unique: one active connection per `(org_id, provider, mode)`.
RLS: select for owner/admin only; no insert/update/delete policy (changes go through RPCs, which
check `app.has_org_role(org, owner/admin)`). Secrets are never selectable. Where the secrets live is
Q4.

### 3.2 `payment_links`

`id`; `org_id`; `connection_id`; `invoice_id` with FK `(invoice_id, org_id)` → `invoices`;
`provider_link_id`; `short_url`; `requested_paise bigint > 0`; `currency`; `status`
(`active|paid|expired|cancelled`); `expires_at`; `created_at`.
Unique `(connection_id, provider_link_id)`. At most one `active` link per invoice (partial unique
index). A link is cancelled by RPC when its invoice becomes `paid`, `void` or `written_off`.
RLS: select for members; writes by RPC.

### 3.3 `client_virtual_accounts`

`id`; `org_id`; `connection_id`; `account_id` with FK `(account_id, org_id)` → `accounts`;
`provider_va_id`; `account_number`, `ifsc` (display, so the client knows where to pay); `status`
(`active|closed`); `created_at`.
Unique `(connection_id, provider_va_id)`; at most one `active` VA per `(connection_id, account_id)`.
RLS: select for members; writes by RPC. A closed VA keeps its row so late credits still resolve to
the client.

### 3.4 `gateway_events` and `money_events`

`gateway_events` (delivery log, small): `id`, `connection_id`, `org_id`, `provider_event_id`,
`event_type`, `body_sha256`, `received_at`, `outcome` (`stored|duplicate|ignored|invalid`).
Unique `(connection_id, provider_event_id)`. **No body.** Select for owner/admin; no write policy.

`money_events` (one row per money movement, matched or not):

| Column | Notes |
| --- | --- |
| `id`, `org_id`, `connection_id` | |
| `kind` | `payment` \| `bank_credit` \| `refund` \| `chargeback` |
| `provider_object_id` | unique with `(connection_id, kind)` |
| `parent_event_id` | for `refund`/`chargeback`: the original event; self FK `(parent_event_id, org_id)`; null while `parent_missing` |
| `amount_paise` | `bigint`, `check (> 0)` |
| `applied_paise` | `bigint not null default 0`, `check (applied_paise between 0 and amount_paise)` |
| `fee_paise`, `fee_tax_paise` | `bigint not null default 0`, our cost, **never netted from the invoice** |
| `currency` | `char(3)`, same ISO check as `payments` |
| `occurred_at` / `paid_on` | timestamptz and org-timezone `date` |
| `method`, `bank_reference`, `payer_note` | allow-listed text, note max 140 chars |
| `hint_invoice_id`, `hint_account_id` | from our own link / VA; composite FKs with `org_id` |
| `status` | `pending` \| `applied` \| `needs_review` \| `unmatched` \| `on_account` \| `dismissed` \| `reversed` |
| `confidence` | `confident` \| `review` \| `none`; `reasons text[]` (for example `link_reference`, `exact_amount`, `invoice_no_in_note`, `tds_shaped`, `possible_duplicate`); `suggested jsonb` (list of `{invoice_id, amount_paise}`, validated, capped at 20) |
| `resolved_by`, `resolved_at` | null `resolved_by` plus `status = applied` means auto-applied |
| `created_at`, `updated_at` | |

Indexes: `(org_id, status, occurred_at desc)` for the tabs; `(org_id, bank_reference)` where not null
for duplicate detection. RLS: select for members (they work the tabs); no write policy; every change
goes through the RPCs in 3.5.

### 3.5 Changes to `payments`

1. `money_event_id uuid null`, FK `(money_event_id, org_id)` → `money_events (id, org_id)`.
   `unique (money_event_id, invoice_id)`: one money event can **split across invoices** (several
   rows) but never hit the same invoice twice. Manual payments keep it null.
   The discriminator for "came from a gateway" is `money_event_id is not null`. **We do not add a
   value to PR #61's `record_source` enum**, to avoid two PRs editing one enum and to keep this work
   independent of #61's merge order. `source` stays `manual` for these rows, which is what lets
   `tally_queue_receipt` accept them.
2. `tds_amount numeric(15,2) not null default 0 check (tds_amount >= 0)`.
   `amount` stays "cash that arrived". Settlement credited to the invoice is
   `amount + tds_amount`. Change the existing `amount > 0` check to
   `amount >= 0 and amount + tds_amount > 0`, so a later TDS-only credit is representable.
   **This is the issue #35 TDS decision; the schema is gated on Q1.** Every place that sums paid
   amount changes to count `amount + tds_amount`; **table 3.5-A below lists all of them**, found by
   grepping `src/` and `supabase/` for `payments(` embeds, `.from("payments")`, `sum(amount)` and
   `sum(p.amount)`. Add a test that grep-fails CI if a new sum over payments appears without the TDS
   term.
3. **Lock the table down.** Replace `payments_rw_member` with select-only for members. Inserts,
   updates and deletes go through `payment_record`, `payment_apply_event`, `payment_reverse` (all
   `security definer`, `set search_path = ''`, `app.is_org_member` / role checks, rows locked
   `for update`). This fixes the present hole and is the only way to keep "applied ≤ amount"
   true under concurrent requests. Apply, dismiss and reverse need **owner/admin** (members read,
   same split as Tally approval; Q6).
4. Reversal **deletes the payment rows through the RPC** (the audit trigger keeps the before-image),
   because balances are sums and `amount > 0` forbids negative rows. If a live `tally_writes` row
   exists for the payment (status not `failed`/`cancelled`), the RPC refuses with
   `posted_to_tally` unless the caller passes an explicit acknowledgement; the UI then says the
   receipt must also be reversed in Tally by hand. (`tally_writes.payment_id` is
   `on delete set null`, so the audit trail still shows it.)

#### Table 3.5-A: every place that sums or reads paid amount (grep of `develop` at `3c25b26`)

| File : line | What it does today | What changes |
| --- | --- | --- |
| `supabase/migrations/20260816140000_review_hardening.sql:155` | **The live `v_invoice_aging`** (it re-creates the view and excludes `written_off`): `sum(amount) as paid`, feeding `amount_paid`, `balance`, `is_overdue` | New migration `create or replace view` with `sum(amount + tds_amount)`. `v_account_balances` reads this view, so it follows with no edit of its own. |
| `supabase/migrations/20260816120600_views.sql:32` | The **original** `v_invoice_aging` with the same `sum(amount)`; superseded by the row above | Do not edit the old migration (history is immutable). Listed so nobody "fixes" it there and misses the live one. |
| `supabase/migrations/20260919120000_dashboard_api.sql:149` (comment at `:12`) | In the broken-promise function: `i.amount > coalesce((select sum(p.amount) ...), 0)` | `sum(p.amount + p.tds_amount)` in a new `create or replace function`. A wrong value here wrongly counts a TDS-settled invoice as an unpaid, broken promise and raises the priority modifier. |
| `src/lib/services/book.server.ts:179` | Read embed `payments(amount, paid_on)` | Select `tds_amount` too (and widen the row type at `:148`). |
| `src/lib/services/book.server.ts:197` | `paidPaise = row.payments.reduce((sum, p) => sum + toPaise(p.amount), 0)`; drives `outstandingPaise`, the dashboard, chase queue (`chase-scheduler`, `dashboard-api`, `accounts-api`) and `partiallyPaid` at `:230` | `toPaise(p.amount) + toPaise(p.tds_amount)`. Also `:201`: the "settled on" date uses the last `paid_on`; a late TDS-only credit would move it, so decide whether settled-on means last cash or last credit. |
| `src/lib/services/accounts-api.server.ts:542` to `:546` | Payments tab query: `select("id, amount, paid_on, method, reference, ...")` | Add `tds_amount` to the select and to `PaymentRow` (`:521` area). |
| `src/lib/services/accounts-api.server.ts:562` | `paidPerInvoice` per invoice: `+ toPaise(row.amount)`; feeds `balance` | Add `toPaise(row.tds_amount)`. |
| `src/lib/services/accounts-api.server.ts:574` | `received_90d` stat: `sum + toPaise(r.amount)` | **No change, on purpose**: "received" means cash that arrived. Confirm with Q1 so TDS is not shown as received. |
| `src/lib/services/accounts-api.server.ts:582` and `src/lib/services/accounts-rules.ts:444` | `paymentStatus(gross, balance, tdsRate)` **infers** a "TDS shortfall" when the remaining balance is about the expected TDS (on gross or on gross/1.18, ±₹1) | Behaviour change, not a sum: once `tds_amount` is recorded the balance is 0 and the label is "Settled in full". The inference stays only for unrecorded TDS (balance still open), and `accounts-rules.test.ts:298` to `:308` must be updated. This code already knows both TDS conventions; reuse it for rule R8 in section 4. |
| `src/lib/services/invoices.ts:136` and `:137` | Query `select("invoice_id, amount")` over all of the org's payments, paged by 1000 | Add `tds_amount`. |
| `src/lib/services/invoices.ts:160` to `:165` | **Float** sum in rupees: `Math.round((current + payment.amount) * 100) / 100` into `amount_paid` | Rewrite on integer paise with the shared helpers (issue #36), then add `tds_amount`. See the note below. |
| `src/routes/app/invoices.tsx:55`, `:1113`, `:1275` | `amount - amount_paid` in float rupees, shown with `formatINR(String(...))` | No separate sum, but it consumes the float from `invoices.ts:165`; follows when that is fixed. |
| `src/lib/supabase/types.gen.ts` | Generated `payments` row type | Regenerate (`bun run db:types`) after the migration. |
| PR #61, `tally_queue_receipt` (reads `payments.amount`) and `tally_apply_batch` (updates `amount` on Tally-sourced payments) | Not on `develop` | Post the **cash** `amount`, not `amount + tds_amount`, unless Q1 says otherwise; re-check when #61 merges (see the Tally note in the Summary). |

Not on the list because they do not sum payments: `dashboard-api.server.ts`, `chase-scheduler.server.ts`
and the Payments/Invoices pages other than the rows above. They read `outstandingPaise` from
`book.server.ts`, which is why that one reduce at `:197` matters most. `src/lib/services/*.mocks.ts`
and tests carry fixture payments and need `tds_amount: "0.00"` added.

**Note on `invoices.ts` and issue #36.** `invoices.ts` is the one place that does money arithmetic in
**float rupees** (PostgREST returns `numeric(15,2)` as a JS number, and `:165` rounds after every
step to hide drift). Every other site above already works in integer paise via `toPaise`. Adding
`tds_amount` to a float sum would make the TDS rule rest on code that issue #36 is meant to replace,
so **phase 1 must be built after #36** and must not copy the float pattern. If #36 slips, phase 1
may only proceed after `invoices.ts:160` to `:165` is moved to paise on its own, in a separate PR.

### 3.6 RLS and org isolation, in one place

- Members read their org's rows: `app.is_org_member(org_id)`. Nothing else is readable.
- No table above has an insert/update/delete policy for `authenticated`. Writes happen in RPCs
  (user actions, role-checked) or via service role (webhook, sweeper, poll).
- The service-role paths take `org_id` **only** from the `gateway_connections` row. Composite FKs
  `(x_id, org_id)` mean a payload-supplied or hinted id from another org simply violates the
  constraint: a hinted invoice from another org is dropped and the event goes to Unmatched.
- Test (SQL, in the `scripts/db-local/tally.test.sql` style): user of org A selects zero rows of
  org B's money events, links, VAs and connections; direct insert/update/delete on `payments` and on
  every new table is denied for `authenticated`.

---

## 4. Matching, confidence, and what a human does

Inputs: the money event, plus the org's invoices and accounts. Candidate invoices are only those in
the **same org and currency** with derived status `open` or `partially_paid`. `outstanding` =
`amount - sum(amount + tds_amount)` of its payments, all in paise. Aging is untouched (domain rule:
aging never resets on partial payment).

Rules run in order; the first rule that fires decides. All matching is a pure function
(`src/lib/payments/match.ts`, unit-tested without a database).

| # | Situation | Result |
| --- | --- | --- |
| R0 | `currency` not INR, or no org-resolvable account/invoice, or the VA/link row is missing | **Unmatched** (`reasons: no_candidate`) |
| R1 | Came via our payment link, linked invoice is `open`/`partially_paid`, amount ≤ outstanding | **Confident**, apply `amount` to that invoice |
| R2 | R1 but amount > outstanding | Apply `outstanding`; remainder is an overpayment: **Needs review** (`overpayment`) |
| R3 | R1 but invoice already paid, void, written off | **Needs review** (`invoice_not_open`); likely refund |
| R4 | Bank credit to a client's VA; `payer_note` contains **exactly one** open invoice number of that account as a whole token (normalised with `app.normalize_invoice_number`; `INV-42` is **not** `INV-0042`), amount ≤ outstanding | **Confident**; partial payments allowed because the payer named the invoice |
| R5 | VA credit, no note match, amount equals the outstanding of **exactly one** open invoice of the account | **Confident** |
| R6 | VA credit, amount equals outstanding of **two or more** open invoices (ambiguous) | **Needs review**, both suggested |
| R7 | VA credit, amount equals the **total** outstanding of the account | **Needs review**, suggested "oldest due first" split |
| R8 | **TDS shape**: account has `tds_rate`, amount within ±₹1 of `outstanding - tds(outstanding)` for exactly one invoice | **Needs review** (`tds_shaped`), suggested `amount` + `tds_amount` |
| R9 | VA credit, none of the above | **Unmatched** (account known, invoice unknown) |
| D | Same `bank_reference` already on another event or payment of this org, **or** same invoice + amount + date within 24 h of an existing payment | **Needs review** (`possible_duplicate`), overrides R1 to R8 |

Why not auto-apply more: a wrong auto-apply silently marks an invoice paid and stops chasing, which
is worse than one extra click. Confident is deliberately narrow: our own reference, or an exact
amount that points at exactly one invoice. TDS is **never** auto-applied: we store only `amount`
(gross), but TDS is usually computed on the pre-GST base, so any expected-net figure is an
approximation (Q1).

**Never** auto: anything touching a `written_off`, `void` or `draft` invoice, any split across more
than one invoice, any event flagged duplicate.

### 4.1 What each tab means and what a human does

| Tab | Content | Human action |
| --- | --- | --- |
| **Confident** | Events **already applied automatically** (R1, R4, R5), last 30 days, with who/what matched them (`reasons`) | Glance. **Undo** (reverse) if wrong; the money moves to Needs review. No action needed otherwise. |
| **Needs review** | Not applied. Shows the suggested allocation and why it is not trusted | **Apply** the suggestion or edit the split (invoice, amount, TDS), **Keep on account** (`on_account`: recorded, not netted against invoices, shown on the account page), or **Dismiss** with a reason (for example not ours, refunded). |
| **Unmatched** | Money with no candidate | **Pick the invoice(s)** (search by account/number) and apply; **Keep on account**; or **Dismiss** with a reason. |

State machine: `pending → applied | needs_review | unmatched`; `needs_review|unmatched → applied |
on_account | dismissed`; `applied → reversed` (undo, or a refund/chargeback the human accepts);
`reversed → needs_review` is re-matching, never automatic. `applied_paise` equals the sum of the
event's allocations; `status = applied` requires `applied_paise = amount_paise`, a partly applied
event stays `needs_review` for the rest.

Allocations the human edits are validated server-side in `payment_apply_event`: each invoice in the
same org and currency, `sum(allocated) ≤ amount - applied`, each allocation ≤ that invoice's
outstanding unless the human explicitly allows over-allocation (rejected by default), and the event
row locked `for update`.

Bulk actions state the count ("Apply 12 payments"), per the UI rules. Every apply and reverse is
audit-logged by the trigger and carries `resolved_by`.

---

## 5. Interaction with PR #61 (approval before Tally receipts)

Principle: **a gateway payment never reaches Tally without the existing approval step.** The
webhook never calls `tally_queue_receipt`.

1. **Applying** a gateway payment inserts `payments` with `source = 'manual'` and `money_event_id`.
   It is then eligible for "Post to Tally" like any manual payment, subject to #61's rules (invoice
   and account from Tally, INR, a live connection). Nothing is queued automatically.
2. **Posting is a human step**, as in #61: a member asks, an owner/admin approves. The deposit
   ledger is chosen by the user today. Auto-suggesting it from an org default ledger (so the Payments
   page can offer "Post 5 payments to Tally") needs a small change in #61's function (an
   `auth.uid()`-free variant is **not** wanted, because it would bypass approval). Do that in
   phase 7, after #61 merges.
3. **One write in flight per invoice** (`tally_writes_one_in_flight_per_invoice`): two gateway
   payments for one invoice cannot both be queued at once. The UI must queue the second after the
   first is `confirmed`, and show "waiting for the previous receipt" rather than the raw error.
4. **Double counting, the real clash.** `tally_apply_batch` creates a payment from every Tally
   receipt it matches by invoice number, unless it carries our marker. A bookkeeper who sees the
   bank credit and enters the receipt in Tally by hand produces a receipt **without** our marker, so
   the next sync would add a second payment next to the gateway one. Rule, to be implemented in
   `tally_apply_batch` in phase 7 (it mirrors the existing marker-link branch): before inserting a
   Tally-sourced payment, look for an **unlinked gateway payment** on the same invoice with the same
   `amount + tds_amount` (in paise) and `paid_on` within 3 days. If exactly one exists, **link**
   it (set `source = 'tally'`, `source_ref`) instead of inserting. If several exist, insert the
   Tally payment and mark the pair `possible_duplicate` for review. Until phase 7 ships, a
   `possible_duplicate` banner (rule D) is the only protection, so phase 7 must not slip far behind
   phase 3 for orgs that connect both.
5. **Tally voids the invoice** (cancelled or deleted in Tally): payments stay (FK is `restrict`),
   the invoice is `void`, and the money event stays `applied` against a void invoice. A nightly
   check lists these as Needs review (`invoice_not_open`), because the money was received but the
   book no longer has the bill.
6. **Tally is master for synced records**: a gateway apply must not edit a Tally invoice's amount,
   number or dates. It only inserts `payments` rows, which #61 already allows.
7. **Migration order.** Our migrations are timestamped after `20261204120000`. Phases 1 to 6 do not
   touch #61's objects, so they can be written before #61 merges; phase 7 must follow it. If #61's
   `payments` changes move, only section 3.5 needs a rebase.

---

## 6. Failure cases

| Case | Behaviour |
| --- | --- |
| **Webhook arrives late** (after the invoice was paid by hand, by Tally, or voided) | Matching sees the invoice no longer open or a duplicate shape (D, R3) → Needs review. Never applied automatically. |
| **Event arrives before its data** (VA credit before we saved the VA row, link event before the link row commits) | Stored as `pending` with no hint; the sweeper re-matches after 1 min; after 24 h still no candidate → Unmatched. |
| **Refund** | `kind = refund`, `parent_event_id` links to the original. If the parent is unknown, `parent_missing`, retried by the sweeper. If the parent was applied: **Needs review** "Refund of ₹X on INV-…". Accepting reduces or deletes that allocation through `payment_reverse`; partial refunds reduce, they do not delete. Never automatic. If the payment was already posted to Tally, see 3.5 point 4. |
| **Chargeback / dispute** | Stored as `kind = chargeback`; a dispute *opening* only raises a notice (balance unchanged); a dispute *lost* is a Needs-review reversal like a refund. Never sets `invoices.disputed_at` automatically (that field means the **client** disputes the invoice, a different thing). Provider states: verify in docs (Disputes). |
| **Wrong amount** | Link under/over-pay: R1/R2. VA credit that fits no rule: Unmatched; the human may keep it on account. Never rounded to fit. |
| **Same payment twice** | Same event redelivered: delivery unique index. Different event, same payment: money unique index. Same UTR/amount arriving through two different paths (link and VA, or gateway and Tally): rule D and section 5.4. |
| **Out-of-order events** (refund before payment, captured before authorised) | State only moves forward; unknown parent held as `parent_missing`. |
| **Concurrent humans** (two people apply the same event) | `payment_apply_event` locks the event row `for update`; the second sees `applied` and gets `already_resolved`. |
| **Our endpoint down** | Provider retries (verify window); daily poll (2.6) backfills afterwards. |
| **Secret rotated or leaked** | Revoke the connection; webhook returns 401; events during the gap are backfilled by the poll with the new keys. Rotation is a phase 3 RPC, not a manual SQL step. |
| **Provider sends a non-INR or unknown currency** | Stored, Unmatched, `currency_not_supported`. |
| **Amount exceeds JS safe integer, or is not an integer** | Adapter rejects; delivery row `outcome = invalid`. |

---

## 7. Test plan

Unit tests under `src/lib/payments/` with `bun test`; database tests as SQL in the
`scripts/db-local/` style used by #61.

### 7.1 Webhook fixtures (`src/lib/payments/__fixtures__/<provider>/`)

Hand-written JSON bodies **until the first real sandbox capture**, which then replaces them (as #61
notes for Tally). A `signBody(secret, rawString)` test helper produces valid signatures. Fixtures:
payment captured; payment failed; link paid (full); link paid (partial); VA credited with an invoice
number in the note; VA credited with no note; VA credited, closed VA; refund full; refund partial;
dispute opened; dispute lost; an unrelated event type; a body with a safe-integer-exceeding amount;
a non-INR payment; a fractional amount (`1` paise) and a large one (999999999999999 paise).

Signature cases (all must hold):

- valid signature → 200, one `gateway_events` row, one `money_events` row;
- **bad signature** (one byte changed) → 401, **zero rows written**;
- missing signature header → 401;
- signature computed over a **re-serialised** body (whitespace/key order changed) → 401;
- signature valid for connection A's secret, sent to connection B's URL → 401 (cross-tenant);
- unknown and revoked `connectionId` → the same 401 body as a bad signature;
- oversized body → 413 before any hashing work;
- error paths never log the body, header or secret (assert on captured logs).

### 7.2 Idempotency

Same event twice → one money event, second response 200; two **different** event ids for the same
payment → one money event; concurrent delivery of the same event (two requests in parallel) → one
row, no 5xx; ingest succeeded but matching crashed → event stays `pending`, the sweeper applies it
once.

### 7.3 Matching (pure function, table-driven)

One case per rule R0 to R9 and D. Plus: `INV-42` vs `INV-0042` (must not match each other); two open
invoices of equal amount (R6, never Confident); partial payment with a named invoice (R4) vs without
(Needs review); overpayment by 1 paise; TDS boundary at ±₹1; account with `tds_rate = null`;
invoice of another org hinted (dropped, Unmatched); `void`/`written_off`/`draft` invoice never a
candidate; money all in `bigint` (assert no `number` arithmetic via a lint test on the module).

### 7.4 Database

RLS isolation (3.6); `payments` writes denied for `authenticated`; `payment_apply_event` rejects
over-allocation, cross-org invoice, wrong currency, double apply (`for update`); two parallel applies
never exceed `amount_paise`; `payment_reverse` blocked after a live Tally write; TDS settlement:
`amount + tds_amount` settles the invoice to `paid`, aging unchanged; every sum site updated for TDS
(views and dashboard function return identical balances before and after, for payments with
`tds_amount = 0`).

### 7.5 Interplay with Tally (after #61)

Gateway payment then approved and posted: Tally's receipt returns with our marker and links, **one**
payment remains. Gateway payment then a hand-entered Tally receipt with the same amount: linked, one
payment. Two equal gateway payments on the same invoice: Tally receipt links to exactly one; the
other stays. Second write for an invoice while one is in flight: refused with the friendly error.

### 7.6 End to end (sandbox, manual, per phase)

Razorpay test mode: create link, pay it, see Confident; pay a VA by test transfer (verify what test
mode supports), see Confident/Unmatched; refund it, see Needs review. Record real replies as
fixtures.

---

## 8. Phases (one PR each)

Each phase is shippable alone and leaves the app working.

1. **Money model and manual flow** (no gateway). Q1 answered first. `payments.tds_amount`, relaxed
   amount check, sum sites updated, `payments` locked down behind `payment_record` /
   `payment_reverse`, the "Record payment" and "Reverse" actions from issue #35, TDS in the
   allocation modal fixed. **Must follow #36**: `invoices.ts:160` to `:165` sums in float rupees and
   is a site that has to change (table 3.5-A); build phase 1 on #36's paise helpers, not on that
   pattern.
2. **`money_events` and the matcher**, fed by fixtures and a manual "add a received payment" path.
   `match.ts`, `payment_apply_event`, Payments page tabs show real counts and the Apply / Keep on
   account / Dismiss / Undo actions. Still no gateway.
3. **Gateway connection and webhook endpoint.** `gateway_connections` with Vault secrets, adapter
   interface and the Razorpay adapter for parsing/verification only, `gateway_events`,
   `money_event_ingest`, the endpoint, sweeper. Signed-fixture tests (7.1, 7.2). Money events appear
   in the existing tabs.
4. **Payment links.** `payment_links`, create-per-invoice action, link-paid → Confident (R1 to R3),
   cancel on settle. Adding the link to reminder emails is a **separate** PR in the chasing area.
5. **Virtual accounts.** `client_virtual_accounts`, create-per-account, credits matched by R4 to R9,
   VA shown on the account page.
6. **Refunds, chargebacks, reconciliation poll.** `kind = refund|chargeback`, `parent_missing`,
   reversal flow, daily poll, `possible_duplicate` rule D hardened with UTR.
7. **Tally interplay**, after #61 merges: dedupe in `tally_apply_batch` (5.4), "Post to Tally"
   suggestions for gateway payments, friendly one-in-flight handling, org default deposit ledger.

Phases 1 and 2 are useful even if no gateway is ever connected, and they carry the risky schema
change (TDS) before any external system depends on it.

---

## 9. Open questions (need an answer before the phase noted)

1. **TDS meaning (blocks phase 1).** Confirm: is the bank receipt normally already **net of TDS**, so
   the invoice should be credited `amount + tds_amount` (our recommendation, as issue #35 suggests)?
   Is TDS computed on the invoice **gross or the pre-GST value**? We store only gross, so we may need
   an optional "taxable value" on invoices for TDS matching to be better than approximate. Does the
   client's TDS arrive later (Form 26AS) as a separate credit, so a TDS-only payment is real?
2. **Gateway account (blocks phase 3).** Razorpay, or another? Does each organisation bring its own
   account (our assumption, we never touch funds), or do we want one platform account that settles
   to customers? The second likely needs the provider's marketplace product and regulatory review.
   Which sandbox account do we develop against, and who creates it?
3. **Legal/compliance (blocks go-live).** Does the per-organisation model keep us outside
   payment-aggregator rules? Do virtual accounts need extra KYC on the organisation or the client?
   What do the terms say about gateway fees and disputes?
4. **Who holds the keys (blocks phase 3).** Per-organisation API secrets and webhook secrets must be
   stored somewhere. Supabase Vault, or an app-level key in Cloudflare secrets? This must be
   decided together with #63 (encryption at rest). Who can add or rotate them: owner only, or
   owner/admin? Where is the rotation procedure written down?
5. **Fees.** Do we record the provider's fee and tax (we propose yes, as informational, never netted
   from the invoice), and do we show them to the user?
6. **Who may apply.** Owner/admin only to apply, dismiss and reverse (our proposal, mirrors Tally
   approval), or any member? Should Confident auto-apply be switchable per organisation?
7. **Free-text remitter note.** It may contain a person's name. We store at most 140 characters and
   only for matching. Keep it for how long (proposal: purge the text 90 days after the event is
   resolved)? Add it to the privacy text?
8. **On-account credit.** When money is kept on account, should it appear in account balances
   (netted against outstanding) or stay display-only until applied? We propose display-only for now,
   to avoid changing "outstanding and overdue are always separate" reporting.
9. **Refund authority.** Do we ever **issue** refunds through the gateway from this app, or only
   record refunds the organisation does in the provider's dashboard? This spec assumes record-only.
10. **Currency.** INR only for now (Tally write-back is INR-only too). Confirm that foreign-currency
    gateway money should go to Unmatched, not be converted.

---

## 10. Out of scope

Issuing refunds from the app, settlement-to-bank reconciliation, GST or e-invoicing, bank-statement
import, subscription billing, payouts, and auto-sending reminders with links (phase 4 only creates
the link; putting it in the reminder email belongs to the chasing work).
