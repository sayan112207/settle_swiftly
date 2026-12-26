-- public.payments: members may read, not write.
--
-- 20260816120400_invoices_payments.sql created `payments_rw_member` as
-- `for all`, so any organisation member could insert, update or delete payment
-- rows directly through PostgREST with their own login. Nothing in the app
-- does that today (the only client reads are selects), but nothing in the
-- database stopped it, and a payment row moves an invoice's balance.
--
-- After this migration a member can only SELECT, and only their own org's rows.
-- No app feature changes: every current read still works.
--
-- Writes now have no path through the Data API roles. The functions that will
-- write payments (payments spec, phase 1) are `security definer`, owned by the
-- migration owner, which owns the table and is exempt from its RLS and
-- privileges. PR #61's `tally_apply_batch` is one such function and is
-- unaffected.
--
-- Apply to the dev project first. This changes privileges, so it is a no-op to
-- re-run but not to ignore.
--
-- Deliberately not here: columns, new functions, or revoking TRUNCATE /
-- REFERENCES / TRIGGER (not reachable through PostgREST; separate decision).

drop policy if exists payments_rw_member on public.payments;

drop policy if exists payments_select_member on public.payments;

create policy payments_select_member on public.payments
  for select to authenticated
  using (app.is_org_member(org_id));

-- The policy removal already denies writes under RLS. The revoke makes the
-- denial independent of RLS, so a future policy added by mistake cannot
-- reopen it.
revoke insert, update, delete on table public.payments from anon, authenticated;
