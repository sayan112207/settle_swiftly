# Payments: gateway integration and reconciliation — design spec

Status: **design only**. No code, no migrations. Written against `develop` at `3c25b26` and PR #61
(Tally integration, still open). Every claim about the repo below was checked in the files named.
**The gateway is Stripe (test mode only during the build).** Every statement about Stripe's behaviour
is marked **verify in docs** with the page to check: it was written from memory, **not** from the
documentation, and nothing here should be read as a statement of Stripe's real API. The first
`verify` to settle is whether an Indian business can take INR payments from Indian customers on
Stripe at all (section 1.3); the design depends on it.

Related: issue #35 (payments backend), #36 (shared CSV and money helpers), #63 (contact encryption
and raw provider events), PR #61 (`docs/tally-integration.md`).

---

## Summary

**Goal.** Let an organisation get paid through a gateway (Stripe, test mode only for now) and have every rupee
that arrives land on the right invoice, or in a queue where a person can fix it. Matching is
conservative: only our own reference, or an exact amount that points at exactly one invoice, is
applied automatically.

**How it works, in five lines.**
1. Each organisation connects **its own** Stripe account; money settles to it, never through us. In
   the build phase everything runs in Stripe **test mode**; no live money moves.
2. One way to be paid in the build: a **payment link per invoice**. A **virtual bank account per
   client** is designed but **deferred** (Stripe may not offer it in India; phase 5).
3. A signed webhook (verified on the raw body, deduplicated by event id) stores a small
   allow-listed record of the money: no payer personal data, no raw body.
4. A matcher sorts each record into **Confident** (a safe match; applied with one click, or
   automatically if the organisation turns that on, and can be undone), **Needs review** (a person
   confirms) or **Unmatched** (a person picks the invoice).
5. Applied money becomes ordinary `payments` rows. Nothing reaches Tally without the existing
   approval step from PR #61.

**Biggest changes to what exists.** `payments` gains `tds_amount` and a link to the money event, and
loses open write access for members (writes go through role-checked functions). Every place that
sums paid amounts must count `amount + tds_amount`.

**Biggest risks.** (a) **Stripe may not support our case**: whether an Indian account can charge INR
to Indian customers (rather than only export payments), and which Connect model applies, is
unverified; if the answer is no, Q10 (INR only) and Q2 must be revisited before phase 3. (b) The TDS
rule is decided but an accountant has not yet confirmed it. (c) A bookkeeper entering the same
receipt in Tally by hand would double count unless `tally_apply_batch` links it (phase 7).
(d) Stripe behaviour in this document is unverified.

**Phases (one PR each).** 1 money model and manual flow, 2 money events and matcher, 3 connection
and webhook, 4 payment links, 5 virtual accounts (**deferred**), 6 refunds and reconciliation poll, 7 Tally
interplay. Phases 1 and 2 are useful even if no gateway is ever connected.

### Open questions: owner, status and what each blocks

Owners are **proposed** (Sayan, Shubham, Ansh, or an accountant to be consulted); change them in
review. Full wording of each question is in section 9. Status: **Decided** means answered for the
build phase in "Decisions for the build phase" below; **Open** means still unanswered.

| # | Question | Proposed owner | Status | Blocks |
| --- | --- | --- | --- | --- |
| Q1 | TDS meaning: is the receipt net of TDS, on gross or pre-GST value, and does TDS arrive later (26AS)? | Accountant (Shubham to decide the product rule) | **Decided**; an accountant confirms before live | Phase 1 (unblocked); **go-live** |
| Q2 | Gateway and account model | Sayan | **Decided**: Stripe, test mode only, own account per organisation. Whether Stripe supports India INR and which account model: **Open (verify in docs)** | Phase 3 (blocked only by the verify) |
| Q3 | Legal/compliance: does the per-organisation model avoid payment-aggregator rules? Terms on fees and disputes? | Sayan (with legal) | **Open** | **Go-live** (build proceeds in test mode) |
| Q4 | Who holds the keys | Sayan | **Decided for test keys** (Cloudflare secrets only); live key storage **Open**, decided with #63 | Phase 3 (unblocked); **go-live** |
| Q5 | Record the provider's fee and tax? Show it? | Shubham | **Decided**: record, informational, hidden in the UI | Phase 3 (unblocked) |
| Q6 | Who may apply, dismiss and reverse; auto-apply switchable? | Shubham | **Decided**: owner/admin only; auto-apply OFF by default, per-organisation setting | Phase 2 (unblocked) |
| Q7 | Remitter note: how long, and in the privacy text? | Sayan | **Decided**: 140 characters, deleted after 90 days, privacy text mentions it | Phase 5 (deferred); privacy text before **go-live** |
| Q8 | Money kept "on account": netted or display-only? | Ansh | **Decided**: display only | Phase 2 (unblocked) |
| Q9 | Do we issue refunds from the app, or only record them? | Shubham | **Decided**: record-only | Phase 6 (unblocked) |
| Q10 | Currency | Ansh | **Decided**: INR only (depends on the Stripe India verify above) | Phase 2 (unblocked) |

### Decisions for the build phase

Recorded from the product discussion. They apply to phases 1 to 7 and override anything older in this
document. Where a decision changes a section, the section is updated and says so.

| Q | Decision | What it means in this spec |
| --- | --- | --- |
| Q1 | The invoice is credited **`amount + tds_amount`**. **A person enters TDS**; it is **never auto-applied**. An **accountant confirms the rule before live**. | Section 3.5 point 2 stands. Rule R8 only ever produces a *suggestion*. Note: TDS is deducted on **bank transfers**; a card or UPI payment through a Stripe payment link is the full amount, so in a Stripe-only build TDS appears on **manually recorded** payments, not on gateway money. |
| Q2 | **Stripe, test mode only** in development. **Each organisation brings its own Stripe account.** **No live money passes through a Settle Swiftly account.** | Section 1 is rewritten for Stripe. In the build, one developer test account stands in for an organisation's account. The code **refuses a live key** (section 3.1). Account-model details are **verify in docs** (section 1.3). |
| Q4 | **Test keys live in Cloudflare secrets only.** Live key storage is decided **before go-live, together with #63**. | `gateway_connections` stores **no key material** in the build (section 3.1). Per-organisation key storage (Vault or other) is a go-live task, not a phase 3 task. |
| Q5 | Record the **fee and tax as informational**. **Hidden in the UI.** | Columns exist, are never netted from an invoice, and no screen reads them. Fee may arrive later than the payment (balance transaction, verify), so the columns are nullable (section 3.4). |
| Q6 | **Owner/admin only** to apply, dismiss and reverse. **Auto-apply of Confident matches is OFF by default**, behind a **per-organisation setting**. | Section 4 is updated: with the setting off, Confident matches wait for one click ("Apply 12 confident payments"); with it on, they apply on arrival. Default off, so no payment changes a balance without a person until an owner/admin opts in. |
| Q7 | Remitter note: **140 characters, deleted after 90 days**, **mentioned in the privacy text**. | A `pg_cron` job nulls `payer_note` 90 days after the event's `occurred_at` (a still-unresolved event loses its note too; acceptable, the amount and reference remain). Notes come from bank credits (deferred) or payer-entered fields on a link (verify in docs), so the job ships with whichever arrives first. Privacy text change goes with it. |
| Q8 | **Display only.** | Money kept on account is shown on the account and Payments pages and **not** netted against outstanding. |
| Q9 | **Record-only refunds.** | We never call the refund API. We record refunds made in Stripe's dashboard (section 6). |
| Q10 | **INR only.** | Rule R0 sends any other currency to Unmatched. **Depends on Stripe supporting INR for the account (section 1.3).** |

### Before going live

Nothing in this spec permits live keys or live money until **every** line below is done and recorded
(who, when) in the PR that enables live mode:

- [ ] **TDS rules confirmed by an accountant** (Q1): net-of-TDS receipts, base for the TDS figure
      (gross or pre-GST), TDS arriving later (26AS), and how a TDS-only credit is shown.
- [ ] **Legal check on payment-aggregator rules** (Q3): that the per-organisation model keeps
      Settle Swiftly out of them, plus the terms on fees, refunds and disputes.
- [ ] **Live key storage decided** (Q4), together with #63 (encryption of contact data and stored
      provider data): where per-organisation secrets live, who can add or rotate them, how a leaked
      key is revoked.
- [ ] **Account model decided** (Q2): which Stripe account structure we use for organisations, with
      the Stripe India position confirmed in writing from the docs (INR to Indian customers,
      onboarding for Indian businesses, settlement currency).
- [ ] **Privacy text updated for the remitter note** (Q7): 140 characters, kept 90 days, why.
- [ ] The database check that forces `mode = 'test'` is replaced by a reviewed live-mode migration
      (never a quiet edit), and the "refuse a live key" guard is removed in the same PR.
- [ ] A live-mode dry run with a real small payment between two accounts the team owns, end to end
      (link, webhook, match, apply, refund recorded, Tally post if connected).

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

**Decision (Q2): Stripe, test mode only in development, INR.** Each organisation uses **its own
Stripe account**; money settles to the organisation, not to us, and **no live money passes through a
Settle Swiftly account**. We never hold funds. This is meant to keep us out of payment-aggregator
territory (Q3, a go-live gate, asks legal to confirm).

**Everything about Stripe below is from memory and is marked "verify in docs".** The provider-agnostic
adapter (1.1) exists so that a wrong assumption costs one adapter, not the design.

### 1.1 Provider-agnostic adapter

One small interface per provider, in `src/lib/payments/providers/<name>.ts`. The rest of the app
only sees normalised types. The adapter does five things:

1. `verifyWebhook(rawBody, headers, secret, now)` → boolean. Constant-time. Never parses first.
   Takes `now` so a test can pin the clock (replay window, 2.2).
2. `parseEvent(rawBody)` → a **normalised, allow-listed** `MoneyFact` (section 2.4) or `ignored`.
3. `createPaymentLink(invoice facts)` → provider link id, URL.
4. `fetchFees(provider object id)` → fee and fee tax in minor units, or null if not yet available.
5. `listRecentEvents(since)` for the reconciliation poll (2.6).
6. *Deferred with phase 5:* `createVirtualAccount(account facts)` and `listBankCredits(since)`. Not
   implemented for Stripe unless the docs show it supports them in India (1.3).

Adding a gateway means one new adapter plus fixtures. Matching, storage and UI never mention Stripe.

### 1.2 What each flow needs

| Flow | Needs from the gateway | Needs from us | Notes (all **verify in docs**) |
| --- | --- | --- | --- |
| **Payment link per invoice** | Create a link or hosted checkout for one invoice amount; carry **our invoice id** through to the event (a metadata or client-reference field); an expiry; a way to limit it to one payment | `payment_links` row per invoice; invoice id as the reference; link URL in reminder emails (separate PR) | Stripe has both **Payment Links** (reusable) and **Checkout Sessions** (single, expiring). One per invoice with an expiry may fit Checkout Sessions better; decide from the docs. Check: metadata size limits, whether a link can be capped at one completed payment, whether partial payment of an invoice is possible, which payment methods an Indian account can offer (cards, UPI, netbanking). |
| **Virtual account per client** | **Deferred.** Credit events with the account, amount, bank reference, remitter note | `client_virtual_accounts` row per account | Stripe offers bank-transfer funding with virtual bank accounts in some countries; **verify that India is not among them.** If unsupported, phase 5 waits for a provider that does (section 8). |
| **Webhooks** | Signed events, retry policy, a unique event id, event types for payment success/failure, link or checkout completed, refund, dispute | One endpoint per connection; the endpoint's signing secret | See 2.2 and 2.3 and 1.3. |

### 1.3 What to verify in Stripe's docs before phase 3 (checklist)

Each line is an assumption in this spec. Do not write adapter code until each is answered, and save
the answer (with the page and date) in the phase 3 PR.

| # | Verify | Expected, **unverified** | Page to check |
| --- | --- | --- | --- |
| S1 | **Can an Indian business take INR payments from Indian customers on Stripe?** Is onboarding open to new Indian businesses? Which payment methods work for INR? Is an India account limited to **export** payments only? | Unknown. **If domestic INR is not supported, Q2 and Q10 fail and this whole spec needs a different provider.** | Stripe docs: supported countries and "Stripe in India" (availability, onboarding, supported payment methods, export-payments rules) |
| S2 | **Account model.** Two shapes: (A) the organisation's **own standalone Stripe account**, which we reach with its keys or a restricted key; (B) a **platform** with connected accounts (Connect), where the organisation's account is linked to a Settle Swiftly platform account. Which of A and B can an Indian business and an Indian platform actually use? Under B, "no live money through a Settle Swiftly account" must still hold; does the platform ever hold funds? | Unknown. A is simplest and matches Q2. B may be needed to avoid asking organisations to paste secret keys, but puts a Settle Swiftly platform account in the picture. | Stripe docs: Connect (account types or controller properties, onboarding, country availability, fees and funds flow); API keys and restricted keys |
| S3 | **Signature header and replay window.** Header name; whether the signed string includes a **timestamp**; the algorithm and encoding; whether several signatures can appear (secret rotation); the default tolerance of the official libraries; whether a retried delivery is **re-signed with a new timestamp**. | A header carrying a timestamp and one or more HMAC-SHA-256 signatures over `timestamp.rawBody`. If a timestamp is signed, a **replay window applies** (2.2). | Stripe docs: Webhooks, "Check the webhook signatures" |
| S4 | **Event names.** Payments (payment succeeded/failed, including delayed-method success/failure); payment link / checkout (completed, expired, async variants); refunds (the charge-level and refund-object events, and which are current); disputes (created, updated, closed, funds withdrawn/reinstated). Which of these we need, and which two events describe the **same** payment (so the money layer dedupes, 2.3). | e.g. `payment_intent.succeeded`, `checkout.session.completed`, `charge.refunded`, `refund.*`, `charge.dispute.*`. **Unverified names; do not hard-code them from this table.** | Stripe docs: Event types (API reference, Events), Checkout fulfillment, Payment Links, Refunds, Disputes |
| S5 | **Fees from the balance transaction.** Where the fee and fee tax live; whether the balance transaction exists at the time of the success event or appears later; how to expand it; whether fee details split the tax out; the unit and currency. | Fee on the balance transaction of the charge, possibly **not available immediately**, so we fetch it afterwards (`fetchFees`). | Stripe docs: Balance transactions, Charges (balance_transaction), expanding objects |
| S6 | **Idempotency and retries.** Event id location (body `id`); whether retries reuse it; retry schedule and window in test vs live; delivery order guarantees (none expected). | Same id on retries; automatic retries for days in live mode; no ordering. | Stripe docs: Webhooks, "Retry behavior" and "Handle duplicate events", "Event ordering" |
| S7 | **Amounts and currency.** Smallest-unit rule for INR (paise); zero-decimal exceptions; maximum amounts; whether minimum charge amounts apply. | Integer minor units; INR is two-decimal. | Stripe docs: Currencies |
| S8 | **Test mode.** What test mode supports for India and INR; test keys' prefix (so the app can **refuse live keys**); test clocks; webhook testing from the CLI. | Test keys are distinguishable from live keys by prefix. | Stripe docs: Testing, API keys, Stripe CLI |
| S9 | **Events listing for the poll.** Is there a list-events API, how far back it reaches, pagination, rate limits. | A list endpoint with limited retention. | Stripe docs: Events API |
| S10 | **Remitter or payer free text.** Whether a payment link or checkout can collect custom text from the payer (which would feed `payer_note`). | Possibly via custom fields. If we do not enable them, no free text arrives. | Stripe docs: Checkout and Payment Links custom fields |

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
   (`crypto.subtle.verify` on an HMAC key, not string `===`). **Verify in docs (S3):** Stripe's header
   name, algorithm, encoding and signed string. **Stripe is expected to sign a timestamp together with
   the body**, which means a **replay window applies**: reject a delivery whose timestamp is outside
   the tolerance (start from the docs' default, verify the number) **after** the signature checks out,
   using the adapter's `now`. Two traps to test: (a) **retries**: if a retry is re-signed with a new
   timestamp the window is fine; if a retry reuses the original signature, a long retry delay would
   fall outside the window and be rejected, so settle that in S3/S6 and size the window to match;
   (b) several signatures in one header during secret rotation: accept if **any** matches. The window
   is **defence in depth**; idempotency (2.3) is still what makes a replay harmless.
4. Only after success, `JSON.parse`. A body that was re-serialised (whitespace or key order changed)
   must fail verification; there is a test for it.
5. Never log the body, signature or secret. Log connection id, provider event id, outcome.

### 2.3 Idempotency and safe retries

Two independent layers, because gateways can send **different events for the same money**
(for example a payment event and a link-paid event, **verify in docs**).

1. **Delivery layer.** `gateway_events` has a unique index on `(connection_id, provider_event_id)`.
   **Verify in docs (S6):** that Stripe's event id (expected in the body, read **after** the
   signature check) is the same on every retry. If it is not, fall back to a hash of the raw body.
2. **Money layer.** `money_events` has a unique index on `(connection_id, kind, provider_object_id)`
   (the payment's object id, the refund's id, the dispute's id). Use **one** object as the payment
   key, whichever Stripe events happen to describe it (a checkout completing and its payment
   succeeding are expected to be two events for one payment; **verify in S4 which id is common to
   both**). A second event about the same payment updates the existing row forward only and never
   creates a second payment.

Handler flow, all inside one SQL function `money_event_ingest(connection, event_id, facts)` called
once, so PostgREST's per-call transaction does not split it:

1. Insert the delivery row. On conflict, look at the stored `outcome`. If it is `stored` or `invalid`,
   return `duplicate` and respond **200**. If it is `ignored` and the event type is **supported now**
   (it was not when the row was stored), do not return `duplicate`: in the same statement set the
   outcome to `stored` and continue to step 2, so a replay or a poll (2.6) can still create the money
   row. `body_sha256` alone cannot rebuild the facts, so this works only while the replay carries the
   body.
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

Stored: provider event id; event type; provider object id; kind; `amount_paise bigint` (minor units
as an integer from the provider, rejected if not a safe integer); currency; method category (`upi`,
`netbanking`, `card`, `bank_transfer`, as a plain text label); bank reference where the provider
gives one (bank credits, deferred); **fee and fee tax in minor units, nullable, filled by
`fetchFees` and never shown in the UI (Q5)**; occurred-at timestamp; **our own** reference (invoice
id from a link; client id from a virtual account, deferred); where a bank credit or a payer-entered
field supplies one, a note truncated to **140 characters** (needed to find an invoice number), nulled
**90 days** after `occurred_at` (Q7).

Not stored: payer name, email, phone, VPA/UPI id, card details or fingerprint, bank account numbers,
IP, browser/device data, address, anything under provider metadata that we did not write ourselves.
We match on **our** reference (and, later, the client's virtual account), so none of it is needed.

### 2.5 Provider-side data quality

- Amounts: the adapter returns integer **paise** (minor units; verify the unit in S7). The app handles them as
  `bigint`; across JSON they travel as strings. Convert to `numeric(15,2)` only inside SQL as
  `paise::numeric / 100`, which is exact. Never `Number` arithmetic on money.
- `paid_on` is a `date` computed in the **org's timezone** from the occurred-at timestamp (same rule
  as due dates). A UTC date would put late-evening IST payments on the wrong day.
- Currency must be `^[A-Z]{3}$` (same check as `payments`). Non-INR events are stored and routed to
  Unmatched with reason `currency_not_supported`.

### 2.6 Reconciliation poll and sweeper (safety net)

- **Sweeper** (`pg_cron`, every 5 min, same pattern as `tally-sync`): re-run matching for
  `money_events` still `pending` after 1 minute, and re-try `parent_missing` refunds.
- **Poll** (daily, and on demand): for each active connection, list recent provider events since a
  cursor with an overlap window, feed them through the same `money_event_ingest`. **Each event is
  fed only to the connection that owns it.** Ownership is decided before ingestion, from a
  connection reference we put on the object when we create it (for example the connection id in the
  provider's metadata), or from `account_ref` when each connection has its own provider account. An
  event whose owner we cannot identify is not ingested for any connection and is logged for a person
  to look at. This matters in the build, where every connection lists the same developer account:
  without it, each organisation would receive every event as Unmatched. A refund made in the
  provider's dashboard carries no connection reference, so its owner is the owner of its **parent
  payment**, looked up from the refund's payment reference. A refund whose parent we do not hold yet
  is kept as ownerless and retried by the poll on its next run (the sweeper only retries refunds that
  already have an owner); once the parent arrives, the cross-connection check above still applies.
  The unique indexes
  throw repeats away, exactly like `email_callbacks`. This catches webhooks that never arrived (our
  downtime, provider outage, retry window exhausted). **Verify in docs (S9):** the list endpoint, how
  far back it reaches, pagination and rate limits. The same sweep fills missing fees (`fetchFees`).

---

## 3. Data model

New tables are `public`, RLS enabled, `app.tg_audit()` on each, `updated_at` via
`app.tg_touch_updated_at()`. Each has a composite `(id, org_id)` unique key so other tables can
reference it with `org_id` and make cross-org links impossible.

### 3.1 `gateway_connections`

`id`; `org_id`; `provider` (`stripe`); `mode` (`test`); `account_ref` (the provider's account id, if
the account model needs one; S2); `status` (`active|revoked`); `created_by`; `created_at`;
`revoked_at`. Unique: one active connection per `(org_id, provider, mode)`.

**Test mode only, enforced three ways (Q2, Q4):**
1. `mode` has `check (mode = 'test')`. Going live replaces this check in a reviewed migration (see
   "Before going live"); it is never edited quietly.
2. **The table holds no key material at all.** Test keys and the test webhook signing secret live in
   **Cloudflare secrets** (names to be fixed in phase 3, for example a test secret key and a test
   webhook secret) and are read by the server only. In the build a single developer test account
   stands in for every organisation's account, so one set of secrets serves all test connections.
   **That shared secret cannot prove which connection a delivery belongs to**: a body signed for
   connection A also verifies at connection B's URL. In the build the connection is therefore bound a
   second way: the handler reads the connection reference we put on the object (see 2.6) and
   rejects with the same 401 when it differs from the connection in the URL. With per-organisation
   secrets (live), the signature itself carries the binding. The cross-tenant webhook test below
   must pass in both set-ups.
   Per-organisation secrets (Vault or other) are **not designed here**: that is the live key storage
   decision, taken with #63 (Q4).
3. The server **refuses a key that is not a test key** (by the prefix the docs give, S8) at startup
   and before every call, and the webhook route rejects an event whose `livemode` flag is true
   (verify the flag in S6/S8).

RLS: select for owner/admin only; no insert/update/delete policy (changes go through RPCs, which
check `app.has_org_role(org, owner/admin)`).

### 3.2 `payment_links`

`id`; `org_id`; `connection_id`; `invoice_id` with FK `(invoice_id, org_id)` → `invoices`;
`provider_link_id`; `url`; `requested_paise bigint > 0`; `currency`; `status`
(`active|paid|expired|cancelled`); `expires_at`; `created_at`.
Unique `(connection_id, provider_link_id)`. At most one `active` link per invoice (partial unique
index). A link is cancelled by RPC when its invoice becomes `paid`, `void` or `written_off`.
RLS: select for members; writes by RPC.

### 3.3 `client_virtual_accounts` (**deferred with phase 5; no migration until a provider supports it**)

Kept in the design so a later provider fits. Not built for Stripe unless S2/S1 show it supports
virtual bank accounts in India. Shape if built: `id`; `org_id`; `connection_id`; `account_id` with FK `(account_id, org_id)` → `accounts`;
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
| `fee_paise`, `fee_tax_paise` | `bigint`, **nullable** (null = not fetched yet, 0 = none), informational (Q5): our cost, **never netted from the invoice and never shown in the UI** |
| `currency` | `char(3)`, same ISO check as `payments` |
| `occurred_at` / `paid_on` | timestamptz and org-timezone `date` |
| `method`, `bank_reference`, `payer_note` | allow-listed text; note max 140 chars and **nulled 90 days after `occurred_at`** by a cron job (Q7) |
| `hint_invoice_id`, `hint_account_id` | from our own link (`hint_account_id`: from a virtual account, deferred); composite FKs with `org_id` |
| `status` | `pending` \| `confident` \| `applied` \| `needs_review` \| `unmatched` \| `on_account` \| `dismissed` \| `reversed`. `confident` = safe match **waiting** to be applied (auto-apply is off by default, Q6) |
| `confidence` | `confident` \| `review` \| `none`; `reasons text[]` (for example `link_reference`, `exact_amount`, `invoice_no_in_note`, `tds_shaped`, `possible_duplicate`); `suggested jsonb` (list of `{invoice_id, amount_paise}`, validated, capped at 20) |
| `resolved_by`, `resolved_at` | null `resolved_by` plus `status = applied` means applied automatically (only possible when the organisation's auto-apply setting is on) |
| `created_at`, `updated_at` | |

**Per-organisation setting (Q6):** `payment_auto_apply boolean not null default false`, changeable by
owner/admin only through an RPC and written to the audit log. Its table is decided in phase 2 (an
existing org settings table if there is one, otherwise a one-row-per-org table). Turning it on does
not apply anything retroactively; it affects events that arrive afterwards.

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
   **This is the issue #35 TDS decision (decided: credit `amount + tds_amount`, entered by a person,
   never auto-applied; an accountant confirms before live).** Every place that sums paid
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

**Which rules exist in the Stripe build.** R0 to R3, R8 and D apply to payment-link money and to
manual entries. **R4 to R7 and R9 apply only to bank credits to a client's virtual account, which is
deferred (phase 5)**; they are specified so a later provider fits, and are not built or tested until
then. R8 (TDS shape) can only fire for a bank transfer, so in a Stripe-only build it is dormant.

**"Confident" and auto-apply (Q6).** A Confident result means "safe to apply". By default
(**auto-apply OFF**) the event is stored as `status = confident` and **waits for an owner or admin**:
one click on one event or "Apply 12 confident payments" on the tab. Only when an owner/admin has
switched the organisation's `payment_auto_apply` setting on does a Confident result apply on arrival
(`resolved_by` null). Confident rules do not depend on the setting; only what happens next does.

| # | Situation | Result |
| --- | --- | --- |
| R0 | `currency` not INR (Q10), or no org-resolvable account/invoice, or the link row is missing | **Unmatched** (`reasons: no_candidate` or `currency_not_supported`) |
| R1 | Came via our payment link, linked invoice is `open`/`partially_paid`, amount ≤ outstanding | **Confident**, apply `amount` to that invoice |
| R2 | R1 but amount > outstanding | Apply `outstanding`; remainder is an overpayment: **Needs review** (`overpayment`) |
| R3 | R1 but invoice already paid, void, written off | **Needs review** (`invoice_not_open`); likely refund |
| R4 *(deferred)* | Bank credit to a client's VA; `payer_note` contains **exactly one** open invoice number of that account as a whole token (normalised with `app.normalize_invoice_number`; `INV-42` is **not** `INV-0042`), amount ≤ outstanding | **Confident**; partial payments allowed because the payer named the invoice |
| R5 *(deferred)* | VA credit, no note match, amount equals the outstanding of **exactly one** open invoice of the account | **Confident** |
| R6 *(deferred)* | VA credit, amount equals outstanding of **two or more** open invoices (ambiguous) | **Needs review**, both suggested |
| R7 *(deferred)* | VA credit, amount equals the **total** outstanding of the account | **Needs review**, suggested "oldest due first" split |
| R8 | **TDS shape** (bank transfers only; a **suggestion**, never applied without a person, Q1): account has `tds_rate`, amount within ±₹1 of `outstanding - tds(outstanding)` for exactly one invoice | **Needs review** (`tds_shaped`), suggested `amount` + `tds_amount` |
| R9 *(deferred)* | VA credit, none of the above | **Unmatched** (account known, invoice unknown) |
| D | Same `bank_reference` already on another event or payment of this org, **or** same invoice + amount + date within 24 h of an existing payment | **Needs review** (`possible_duplicate`), overrides R1 to R8 |

Why so careful: a wrong apply silently marks an invoice paid and stops chasing, which is worse than
one extra click. Confident is deliberately narrow: our own reference, or an exact amount that points
at exactly one invoice. **TDS is never auto-applied, whatever the setting** (Q1): a person enters
`tds_amount`. We store only `amount` (gross), but TDS is usually computed on the pre-GST base, so any
expected-net figure is an approximation.

**Never auto, even with the setting on:** anything touching a `written_off`, `void` or `draft`
invoice, any split across more than one invoice, any TDS, any event flagged duplicate.

### 4.1 What each tab means and what a human does

| Tab | Content | Human action |
| --- | --- | --- |
| **Confident** | Safe matches (R1; R4 and R5 later) with the matcher's `reasons`. **Setting off (default):** waiting, status `confident`. **Setting on:** already applied, shown for the last 30 days. | Off: **Apply** (one, or "Apply N confident payments"; owner/admin). On: glance, and **Undo** (reverse) if wrong; the money moves to Needs review. |
| **Needs review** | Not applied. Shows the suggested allocation and why it is not trusted | **Apply** the suggestion or edit the split (invoice, amount, TDS), **Keep on account** (`on_account`: recorded, not netted against invoices, shown on the account page), or **Dismiss** with a reason (for example not ours, refunded). |
| **Unmatched** | Money with no candidate | **Pick the invoice(s)** (search by account/number) and apply; **Keep on account**; or **Dismiss** with a reason. |

State machine: `pending → confident | needs_review | unmatched`; `confident → applied` (an
owner/admin applies it, or immediately when auto-apply is on); `confident → needs_review` (a person
doubts it) ; `needs_review|unmatched → applied | on_account | dismissed`; `applied → reversed` (undo, or a refund/chargeback the human accepts);
`reversed → needs_review` is re-matching, never automatic. `applied_paise` equals the sum of the
event's allocations; `status = applied` requires `applied_paise = amount_paise`, a partly applied
event stays `needs_review` for the rest.

Allocations the human edits are validated server-side in `payment_apply_event`: each invoice in the
same org and currency, `sum(allocated cash) ≤ amount - applied` (the event side counts **cash only**; TDS
never comes out of the event), each allocation's `amount + tds_amount` ≤ that invoice's outstanding
(the invoice side counts **cash plus TDS**, the same unit as `outstanding` above) unless the human
explicitly allows over-allocation **of the invoice**, and the event row locked `for update`. The
event cash cap is never overridable, because `applied_paise` may not exceed `amount_paise`. An
allocation over a cap without the allowance that applies to it is **rejected as a whole**: nothing is
applied. Each invoice row is also
locked `for update`, in ascending id order to avoid deadlocks, and outstanding is re-read under that
lock. The event lock stops one event being applied twice, but two different events for one invoice
would otherwise both read the same outstanding and each apply it.

Apply, dismiss and reverse are **owner/admin only** (Q6); members can read the tabs. Bulk actions
state the count ("Apply 12 payments"), per the UI rules. Every apply and reverse is audit-logged by
the trigger and carries `resolved_by`. "Keep on account" is **display only** (Q8): shown on the
account and Payments pages, never netted against outstanding.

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
   Tally-sourced payment, look for an **unlinked gateway payment** on the same invoice whose **cash**
   `amount` (in paise) equals the receipt's amount and whose `paid_on` is within 3 days. Compare
   cash, not `amount + tds_amount`: a Tally receipt records the money received, so TDS is handled
   separately. Amount and date alone do not prove it is the same payment, because a customer can pay
   the same amount twice in three days. So a candidate is **never linked automatically** on that
   evidence. The link happens only when the receipt carries a reliable shared identifier (our
   marker, or a bank reference equal to the gateway payment's). Otherwise, with one candidate or
   several, the Tally receipt is **held**: stored as pending, **not added to the invoice balance**,
   and the pair is marked `possible_duplicate` in Needs review. A person then picks the matching
   gateway payment (link) or confirms it is a separate payment (insert). Holding delays the balance
   briefly; inserting first would double-count it before anyone looks. Until phase 7 ships, a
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
| **Event arrives before its data** (link event before the link row commits; later, a bank credit before we saved the virtual account row) | Stored as `pending` with no hint; the sweeper re-matches after 1 min; after 24 h still no candidate → Unmatched. |
| **Refund** (record-only, Q9: made in Stripe's dashboard, we never call a refund API) | `kind = refund`, `parent_event_id` links to the original. If the parent is unknown, `parent_missing`, retried by the sweeper. If the parent was applied: **Needs review** "Refund of ₹X on INV-…". Accepting reduces or deletes that allocation through `payment_reverse`; partial refunds reduce, they do not delete. Never automatic. If the payment was already posted to Tally, see 3.5 point 4. |
| **Chargeback / dispute** | Stored as `kind = chargeback`; a dispute *opening* only raises a notice (balance unchanged); a dispute *lost* is a Needs-review reversal like a refund. Never sets `invoices.disputed_at` automatically (that field means the **client** disputes the invoice, a different thing). Provider dispute states and event names: **verify in docs (S4)**. We **record** disputes and refunds; we never issue or answer them from the app (Q9). |
| **Wrong amount** | Link under/over-pay: R1/R2. A bank credit that fits no rule (deferred): Unmatched; the human may keep it on account (display only, Q8). Never rounded to fit. |
| **Same payment twice** | Same event redelivered: delivery unique index. Different event, same payment: money unique index. Same bank reference or amount arriving through two different paths (a link and a bank credit, or gateway and Tally): rule D and section 5.4. |
| **Out-of-order events** (refund before payment, captured before authorised) | State only moves forward; unknown parent held as `parent_missing`. |
| **Concurrent humans** (two people apply the same event) | `payment_apply_event` locks the event row `for update`; the second sees `applied` and gets `already_resolved`. |
| **Our endpoint down** | Provider retries (verify window, S6); daily poll (2.6) backfills afterwards. |
| **Replay of an old signed delivery** | Outside the timestamp tolerance, if Stripe signs a timestamp (S3): 401. Inside it, or if there is no timestamp: the delivery unique index makes it a no-op. |
| **Secret rotated or leaked** | In the build these are test secrets in Cloudflare: rotate in Stripe and Cloudflare; events in the gap are backfilled by the poll. Live rotation and revocation are designed with the live key storage (Q4, go-live). |
| **A live key or a `livemode` event reaches the build** | Refused at startup and per call; the webhook returns 401 and logs the connection id only. |
| **Fee not available yet** | `fee_paise` stays null; the sweeper fetches it later. It never blocks matching or applying. |
| **Provider sends a non-INR or unknown currency** | Stored, Unmatched, `currency_not_supported`. |
| **Amount exceeds JS safe integer, or is not an integer** | Adapter rejects; delivery row `outcome = invalid`. |

---

## 7. Test plan

Unit tests under `src/lib/payments/` with `bun test`; database tests as SQL in the
`scripts/db-local/` style used by #61.

### 7.1 Webhook fixtures (`src/lib/payments/__fixtures__/stripe/`)

Hand-written JSON bodies **until the first real test-mode capture**, which then replaces them (as #61
notes for Tally). Event names and shapes come from S4 once verified; the list below is by meaning.
A `signBody(secret, rawString, timestamp)` test helper produces valid signatures in whatever format
S3 confirms. Fixtures: payment succeeded; payment failed; checkout/link completed (full); a second
event for the **same** payment (must dedupe); delayed-method success and failure; refund full;
refund partial; dispute opened; dispute lost; an unrelated event type; a `livemode: true` event; a
body with a safe-integer-exceeding amount; a non-INR payment; a fractional amount (`1` paise) and a
large one (999999999999999 paise); a payment whose fee is not yet available. *Deferred with phase 5:*
bank credit with an invoice number in the note, with no note, to a closed virtual account.

Signature cases (all must hold):

- valid signature → 200, one `gateway_events` row, one `money_events` row;
- **bad signature** (one byte changed) → 401, **zero rows written**;
- missing signature header → 401;
- **timestamp outside the tolerance** (too old, and too far in the future) with an otherwise valid
  signature → 401, using the pinned `now` (only if S3 confirms a signed timestamp);
- a retry delivery with a new timestamp and a new signature → accepted, and a no-op (idempotent);
- header with two signatures (rotation), one valid → accepted; both invalid → 401;
- a live key configured, or a `livemode: true` event → refused;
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

One case per rule R0 to R3, R8 and D (R4 to R7 and R9 when phase 5 is built). Plus: `INV-42` vs `INV-0042` (must not match each other); two open
invoices of equal amount (R6, never Confident); partial payment with a named invoice (R4) vs without
(Needs review); **auto-apply off: Confident waits as `confident`, nothing changes a balance; auto-apply
on: applies on arrival; TDS never applies in either mode**; overpayment by 1 paise; TDS boundary at ±₹1; account with `tds_rate = null`;
invoice of another org hinted (dropped, Unmatched); `void`/`written_off`/`draft` invoice never a
candidate; money all in `bigint` (assert no `number` arithmetic via a lint test on the module).

### 7.4 Database

RLS isolation (3.6); `payments` writes denied for `authenticated`; **a member (not owner/admin) cannot
apply, dismiss, reverse or change the auto-apply setting** (Q6); the 90-day job nulls `payer_note`
and nothing else (Q7); `gateway_connections` rejects `mode = 'live'`; `payment_apply_event` rejects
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

### 7.6 End to end (Stripe test mode, manual, per phase)

Create a link, pay it with a test method, see Confident (waiting) then apply it; refund it in
Stripe's test dashboard, see Needs review; confirm the fee arrives later and is not shown anywhere.
Record real replies as fixtures. Test mode's limits for India and INR are S8.

---

## 8. Phases (one PR each)

Each phase is shippable alone and leaves the app working.

1. **Money model and manual flow** (no gateway). Q1 decided (an accountant confirms before live). `payments.tds_amount`, relaxed
   amount check, sum sites updated, `payments` locked down behind `payment_record` /
   `payment_reverse`, the "Record payment" and "Reverse" actions from issue #35, TDS in the
   allocation modal fixed. **Must follow #36**: `invoices.ts:160` to `:165` sums in float rupees and
   is a site that has to change (table 3.5-A); build phase 1 on #36's paise helpers, not on that
   pattern.
2. **`money_events` and the matcher**, fed by fixtures and a manual "add a received payment" path.
   `match.ts`, `payment_apply_event`, Payments page tabs show real counts and the Apply / Keep on
   account / Dismiss / Undo actions. Still no gateway.
3. **Gateway connection and webhook endpoint.** **First answer S1 to S10 in writing** (section 1.3).
   `gateway_connections` (test only, **no key material**, Cloudflare test secrets), adapter interface
   and the Stripe adapter for parsing/verification only (signature with replay window), `gateway_events`,
   `money_event_ingest`, the endpoint, sweeper, `fetchFees`. Signed-fixture tests (7.1, 7.2). Money
   events appear in the existing tabs. If S1 says Stripe cannot take domestic INR, **stop here**.
4. **Payment links.** `payment_links`, create-per-invoice action, link-paid → Confident (R1 to R3),
   Apply (or auto-apply if the organisation's setting is on), cancel on settle. Adding the link to reminder emails is a **separate** PR in the chasing area.
5. **Virtual accounts: DEFERRED until a provider that supports them is chosen.** Stripe may not offer
   virtual bank accounts in India (S1/S2, section 1.2); do not build against Stripe on an assumption.
   Kept here, **not deleted**: `client_virtual_accounts`, create-per-account, bank credits matched by
   R4 to R7 and R9, VA shown on the account page, the remitter-note retention job (Q7) and the
   privacy-text change. Nothing in phases 1 to 4, 6 and 7 depends on it; until it is built, bank
   transfers (and so TDS) reach the system only as manually recorded payments.
6. **Refunds, chargebacks, reconciliation poll.** `kind = refund|chargeback`, `parent_missing`,
   reversal flow (record-only, Q9), daily poll, `possible_duplicate` rule D hardened with the bank
   reference where one exists.
7. **Tally interplay**, after #61 merges: dedupe in `tally_apply_batch` (5.4), "Post to Tally"
   suggestions for gateway payments, friendly one-in-flight handling, org default deposit ledger.

Phases 1 and 2 are useful even if no gateway is ever connected, and they carry the risky schema
change (TDS) before any external system depends on it.

---

## 9. Questions: status and wording

Q1, Q2 (partly), Q4 (test keys), Q5 to Q10 are **decided for the build phase**; the decisions are in
"Decisions for the build phase" near the top and are not repeated here. What is **still open**:

1. **TDS (decided; accountant to confirm before live).** Confirm with an accountant: is the bank
   receipt normally already **net of TDS**, so the invoice is credited `amount + tds_amount`? Is TDS
   computed on **gross or the pre-GST value**? (We store only gross; an optional "taxable value" on
   invoices may be needed for suggestions better than approximate.) Does TDS arrive later (Form 26AS)
   as a separate, TDS-only credit?
2. **Stripe fit (open, verify S1 and S2).** Can an Indian business take **INR from Indian customers**
   on Stripe? Which account model (own standalone account, or Connect) does Stripe allow, and does
   either put a Settle Swiftly account in the money path? Who creates the developer test account?
3. **Legal/compliance (open, go-live gate).** Does the per-organisation model keep us outside
   payment-aggregator rules? What do the terms say about gateway fees, refunds and disputes?
4. **Live key storage (open, go-live gate, with #63).** Where per-organisation Stripe secrets live
   (Supabase Vault or other), who may add or rotate them (owner only, or owner/admin), the rotation
   and revocation procedure, and how this ties to encryption of contact data.
7. **Privacy text (decided, to be written).** The remitter note (140 characters, 90 days, why it is
   kept) must be in the privacy text before any bank credit or payer-entered text is stored.

Decided, for the record: Q5 (fee and tax recorded, hidden), Q6 (owner/admin only; auto-apply off by
default, per-organisation setting), Q8 (display only), Q9 (record-only refunds), Q10 (INR only).

---

## 10. Out of scope

Issuing refunds from the app, settlement-to-bank reconciliation, GST or e-invoicing, bank-statement
import, subscription billing, payouts, and auto-sending reminders with links (phase 4 only creates
the link; putting it in the reminder email belongs to the chasing work).
