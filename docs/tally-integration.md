# Tally integration

How Settle Swiftly reads a customer's sales ledger from TallyPrime and writes receipts back. The
product spec is the "Tally integration spec" doc. This file covers what the code does and why.

## Phases

| Phase | What                                                                               | Where                                                                                                                    |
| ----- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 0     | Upload a Tally **Bills Receivable** export (ASCII, comma-delimited) on Add entries | `src/lib/parsers/tally-bills-receivable.ts`, `src/routes/app/add-entries.tsx`                                            |
| 1     | Connector pulls customers, invoices, receipts and cancellations every 15 minutes   | `connector/`, `workers/tally-gateway/`, `src/lib/tally/`, `src/lib/services/tally.server.ts`, migration `20261204120000` |
| 2     | Payments recorded here are posted to Tally as receipts, after an admin approves    | `src/lib/tally/writes.ts`, `tally_queue_receipt` / `tally_approve_write`                                                 |

## How a sync pass runs

`pg_cron` (`tally-sync`, every 15 min) → `POST /api/v1/internal/tally/sync` → `syncAllConnections()`.
For each live connection:

1. **Company.** List the open companies. The first time, exactly one must be open, and it's
   remembered by GUID. After that, the remembered company must be open, or the pass stops rather
   than read another company's books.
2. **Writes.** Post approved receipts (`pushApprovedWrites`, at most 20). Each is marked `unknown`
   before its request goes out, so a pass that dies mid-request leaves it marked for a marker
   search, not a blind retry.
3. **Pull** (`pullTally`):
   - Ledgers under _Sundry Debtors_ altered since the ledger cursor (`$AlterID > n`).
   - **First sync:** bills still outstanding from before the current financial year (Bills
     Receivable report), then vouchers for the financial year, one month per request.
   - **Later syncs:** vouchers altered since the voucher cursor, in one request.
4. **Apply.** Each batch goes to `tally_apply_batch` in one transaction. It's idempotent: the same
   batch twice changes nothing. Cursors only move forward.
5. **Reconcile, weekly.** List this financial year's voucher GUIDs and void what Tally no longer has.
   Tally's incremental export can't see deletions.

The mapping, in `src/lib/tally/map.ts`:

| Tally                                                                        | Settle Swiftly                                                                                                                                                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ledger under Sundry Debtors                                                  | Account. `source_ref` = ledger GUID. Credit period → `term_days`. Email or phone → one "Accounts" contact, if the account has none.                                                         |
| Sales voucher, each **New Ref** bill allocation                              | Invoice. `source_ref` = `<voucher guid>#<bill>`. Due = bill due date, else bill date + credit period.                                                                                       |
| Sales voucher without bill allocations                                       | One invoice. `source_ref` = `<guid>#<voucher number>`. Due on the voucher date.                                                                                                             |
| Receipt or credit note, each **Agst Ref** allocation                         | Payment against the invoice with that bill name. `source_ref` = `<guid>#<bill>`.                                                                                                            |
| Cancelled or optional voucher, or one gone at reconcile                      | Invoice voided, with an activity log entry "X removed in Tally". A receipt's payments are removed (one posted from here is kept, unlinked). A voucher reinstated later reopens its invoice. |
| A bill taken off a voucher that is still there                               | That invoice voided, or that payment removed, the same way.                                                                                                                                 |
| Foreign-currency vouchers, vouchers with no party entry                      | Skipped, and the reason appears in the run's `skipped`.                                                                                                                                     |
| On Account and Advance allocations, and sales allocations other than New Ref | Left out without an entry in `skipped`: they aren't bills we can chase.                                                                                                                     |

**Matching existing data.** On the first sync, an account with the same normalised name is linked
rather than duplicated, and takes Tally's name. On any sync, an open manual invoice with nothing
paid against it, the same account and the same number is linked and takes Tally's amount, with an
activity log entry; a paid, part-paid or void one is left alone and Tally's invoice is created
beside it. After that, Tally owns those records.

## Decisions to review

These differ from the spec or are judgement calls. Each is easy to change.

1. **`source` and `source_ref` columns, not `external_ref`.** `invoices.external_ref` already holds PO
   numbers from CSV imports. The new enum `record_source` covers `manual | import | tally | zoho`.
2. **Invoice-number uniqueness now only applies to records without `source_ref`.**
   `invoices_org_account_number_uniq` is partial. Tally restarts numbering each financial year, so
   `INV-001` can legitimately exist twice for one customer. Synced invoices are unique by
   `(org, source, source_ref)` instead. **This is a domain rule change.**
3. **Auto-linking manual invoices** on first sync, instead of a confirm screen. Linking is logged.
   If we want the confirm screen, `tally_apply_batch` can return candidates instead.
4. **Due date = `greatest(due, issue)`.** Tally allows a due date before the bill date. Our check
   constraint doesn't.
5. **Write-back is receipts only, against Tally invoices only.** The receipt's party ledger and bill
   come from our synced records, never the browser. Only the deposit ledger (bank or cash) is
   chosen by the user. One receipt per invoice can be in flight at a time.
6. **Tally is the master for synced records.** The UI should show them read-only (amount, number,
   dates). Payments recorded here on Tally invoices are fine: they're what write-back posts.
7. **The connector is a dumb pipe.** All XML is built and parsed in the app (TypeScript, unit-tested
   on fixtures). Fixing a Tally quirk is a deploy, not a new installer on every customer's PC.

## What's verified, and what isn't

Verified here:

- `bun test`: parser, XML builder and mapper tests run against fixture replies.
- `scripts/db-local/tally.test.sql` on Postgres 16 with Supabase stubs covers: pairing
  permissions, single-use codes, link/create/financial-year reuse, idempotent rerun, monotonic
  cursors, voids (including multi-bill), queue → approve → mark sent → read back → linked, and
  disconnect.
- End to end on one machine: the connector binary, the gateway under `wrangler dev` (workerd), a
  stand-in for the app's internal endpoints, and a fake Tally serving the fixtures. Pairing, auth,
  relaying, a 3-batch first sync in about 115 ms, `connector_offline`, and close/revoke all worked.
  The real batches then applied cleanly to the local database.
- Windows cross-compile (`GOOS=windows`). `go test -race` passes.

**Not verified:**

- **Against a real TallyPrime.** All request XML and the reply shapes come from Tally's docs and
  public samples. The fixtures are hand-written. First thing to do: open TallyPrime (Educational
  Mode is enough; it only allows dates on the 1st, 2nd and 31st), and run each request in
  `src/lib/tally/requests.ts` through **Help → TallyPrime Developer → API Explorer**, or `curl` it
  at port 9000. Save the real replies as fixtures and fix `map.ts` where they differ. The
  likeliest gaps:
  - Bills Receivable column tags.
  - Whether `$AlterID` filters work on Voucher collections in every release.
  - Import `LINEERROR` text.
- The Windows Credential Manager path, which is only compiled, not run on Windows.
- Supabase itself. Local Postgres with stubs is close but isn't Supabase.

## Not built yet

- **Settings → Integrations → Tally.** The API is ready:
  - `GET /api/v1/integrations/tally` (status and recent runs)
  - `POST …/pairing-codes`
  - `POST …/sync`
  - `DELETE …` (disconnect)
  - `POST …/writes`
  - `POST …/writes/{id}/approve`
- "From Tally" badges and read-only fields on synced invoices and accounts.
- A "Post to Tally" action on a payment, plus a list of pending approvals. `tally_writes` is readable
  by members under RLS.
- A rate limit on `POST /api/v1/connector/pair`. Codes are 8 characters from 31 symbols, about
  8.5 × 10¹¹ values, with a 10-minute TTL. That's fine against guessing at Worker speed, but it
  still needs a limit (Cloudflare rate-limiting rule or KV counter).
- The connector's Windows service, MSI installer, code signing and auto-update. See
  `connector/README.md`.
- Phase 0 for Excel exports. Only CSV/ASCII for now. Excel needs a parser dependency (SheetJS).

## Configuration

| Where   | Name                                   | What                                                        |
| ------- | -------------------------------------- | ----------------------------------------------------------- |
| App     | `TALLY_GATEWAY_URL`                    | The gateway's URL, e.g. `https://connect.settleswiftly.com` |
| App     | `TALLY_GATEWAY_SECRET`                 | Shared secret, app ↔ gateway                                |
| Gateway | `APP_URL` (var), `APP_SECRET` (secret) | See `workers/tally-gateway/README.md`                       |
| DB      | Vault `cron_secret`, `cron_app_url`    | Already used by the other cron jobs                         |

The `tally-sync` cron is enabled by the migration. With no connected org it does nothing.
