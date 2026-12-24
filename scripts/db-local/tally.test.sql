-- Checks for the Tally migration, run against the scratch database that
-- `apply.sh` builds:  psql -d ss_local -v ON_ERROR_STOP=1 -f tally.test.sql
-- Each block raises (and the run stops) on the first broken expectation.

\set QUIET on
set client_min_messages = warning;

-- Fixture: an owner, a plain member, an org, a manual account + invoice that
-- existed before Tally was connected.
do $$
declare
  v_owner uuid; v_member uuid; v_org uuid; v_acc uuid;
begin
  insert into auth.users (email) values ('owner@example.com') returning id into v_owner;
  insert into auth.users (email) values ('member@example.com') returning id into v_member;
  insert into public.orgs (name, created_by) values ('Meridian Traders Co', v_owner) returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, v_owner, 'owner'), (v_org, v_member, 'member');
  insert into public.accounts (org_id, name) values (v_org, 'Patel & Sons Pvt Ltd') returning id into v_acc;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'INV-2088', 100000, '2026-09-03', '2026-10-03');
  -- A manual account Tally never knows about, for the non-Tally receipt check.
  insert into public.accounts (org_id, name) values (v_org, 'Walk-in Customer') returning id into v_acc;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'CASH-1', 500, '2026-09-03', '2026-10-03');
  perform set_config('t.owner', v_owner::text, false);
  perform set_config('t.member', v_member::text, false);
  perform set_config('t.org', v_org::text, false);
end $$;

-- 1. Only owners and admins can create a pairing code.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  perform public.tally_create_pairing_code(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');
  raise exception 'member created a pairing code';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;

select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.tally_create_pairing_code(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');

-- Members can't read pairing codes or call server-only functions.
do $$ begin
  perform count(*) from public.tally_pairing_codes;
  raise exception 'pairing codes readable by members';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.tally_apply_batch(gen_random_uuid(), '{}');
  raise exception 'authenticated could call tally_apply_batch';
exception when insufficient_privilege then null;
end $$;
reset role;

-- 2. Redeeming: once only; a fresh code retires the old connection.
set role service_role;
do $$
declare v_conn uuid;
begin
  select connection_id into v_conn
    from public.tally_redeem_pairing_code(repeat('a', 64), repeat('1', 64), 'ACCOUNTS-PC', '0.1.0');
  assert v_conn is not null, 'redeem returned no connection';
  perform set_config('t.conn', v_conn::text, false);
  begin
    perform public.tally_redeem_pairing_code(repeat('a', 64), repeat('2', 64), 'X', '0.1.0');
    raise exception 'code redeemed twice';
  exception when raise_exception then
    if sqlerrm <> 'pairing_code_invalid' then raise; end if;
  end;
  assert (select connection_id from public.tally_connection_for_token(repeat('1', 64))) = v_conn,
    'token does not resolve to its connection';
end $$;

-- 3. First batch: link the manual account and invoice, create the rest.
do $$
declare
  v_counts jsonb;
  v_batch jsonb := jsonb_build_object(
    'accounts', jsonb_build_array(
      jsonb_build_object('source_ref', 'L-PATEL', 'name', 'Patel & Sons', 'term_days', 30, 'email', 'AP@Patel.example'),
      -- Phone only: the contact is created with email off.
      jsonb_build_object('source_ref', 'L-NORTH', 'name', 'Northline Creative', 'term_days', 45, 'phone', '+91 80 4100 2200')
    ),
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', 'V-2088', 'party_name', 'Patel & Sons', 'invoice_number', 'INV-2088',
                         'amount', '118000.00', 'issue_date', '2026-09-03', 'due_date', '2026-10-03'),
      jsonb_build_object('source_ref', 'V-2117#INV-2117', 'party_name', 'Northline Creative', 'invoice_number', 'INV-2117',
                         'amount', '48000.00', 'issue_date', '2026-09-28', 'due_date', '2026-11-12'),
      -- Same number, two financial years.
      jsonb_build_object('source_ref', 'V-FY25-1', 'party_name', 'Northline Creative', 'invoice_number', '1',
                         'amount', '1000.00', 'issue_date', '2025-04-02', 'due_date', '2025-05-02'),
      jsonb_build_object('source_ref', 'V-FY26-1', 'party_name', 'Northline Creative', 'invoice_number', '1',
                         'amount', '2000.00', 'issue_date', '2026-04-02', 'due_date', '2026-05-02'),
      -- One voucher, two bills.
      jsonb_build_object('source_ref', 'V-MULTI#A-1', 'party_name', 'Northline Creative', 'invoice_number', 'A-1',
                         'amount', '300.00', 'issue_date', '2026-06-02', 'due_date', '2026-07-02'),
      jsonb_build_object('source_ref', 'V-MULTI#A-2', 'party_name', 'Northline Creative', 'invoice_number', 'A-2',
                         'amount', '400.00', 'issue_date', '2026-06-02', 'due_date', '2026-07-02'),
      jsonb_build_object('source_ref', 'V-X', 'party_name', 'Nobody Ltd', 'invoice_number', 'INV-9',
                         'amount', '10.00', 'issue_date', '2026-04-02', 'due_date', '2026-05-02')
    ),
    'payments', jsonb_build_array(
      jsonb_build_object('source_ref', 'R-1#INV-2117', 'party_name', 'Northline Creative', 'invoice_number', 'INV-2117',
                         'amount', '20000.00', 'paid_on', '2026-11-20', 'reference', 'UTR 4417', 'method', 'Receipt')
    ),
    'cursors', jsonb_build_object('ledger', 120, 'voucher', 900)
  );
begin
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, v_batch);
  assert (v_counts ->> 'accounts_linked')::int = 1, format('accounts_linked: %s', v_counts);
  assert (v_counts ->> 'accounts_created')::int = 1, format('accounts_created: %s', v_counts);
  assert (v_counts ->> 'contacts_created')::int = 2, format('contacts_created: %s', v_counts);
  assert (select not c.channel_email from public.contacts c join public.accounts a on a.id = c.account_id where a.source_ref = 'L-NORTH'),
    'phone-only contact has email switched on';
  assert (v_counts ->> 'invoices_linked')::int = 1, format('invoices_linked: %s', v_counts);
  assert (v_counts ->> 'invoices_created')::int = 5, format('invoices_created: %s', v_counts);
  assert not exists (select 1 from public.accounts where name = 'Walk-in Customer' and source = 'tally'),
    'unrelated manual account linked';
  assert (v_counts ->> 'payments_created')::int = 1, format('payments_created: %s', v_counts);
  assert jsonb_array_length(v_counts -> 'skipped') = 1, format('skipped: %s', v_counts);

  assert (select amount from public.invoices where source_ref = 'V-2088') = 118000,
    'linked invoice did not take the Tally amount';
  assert (select term_days from public.accounts where source_ref = 'L-NORTH') = 45, 'term_days not set';
  assert (select email from public.contacts c join public.accounts a on a.id = c.account_id
           where a.source_ref = 'L-PATEL') = 'ap@patel.example', 'contact email not created lower-case';
  assert (select last_alter_id from public.tally_sync_cursors
           where connection_id = current_setting('t.conn')::uuid and object_type = 'voucher') = 900,
    'voucher cursor not stored';

  -- 4. The same batch again changes nothing.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, v_batch);
  assert (v_counts ->> 'accounts_created')::int + (v_counts ->> 'accounts_linked')::int
       + (v_counts ->> 'accounts_updated')::int + (v_counts ->> 'invoices_created')::int
       + (v_counts ->> 'invoices_linked')::int + (v_counts ->> 'invoices_updated')::int
       + (v_counts ->> 'payments_created')::int + (v_counts ->> 'payments_updated')::int = 0,
    format('second run was not a no-op: %s', v_counts);

  -- 5. A cursor never moves backwards.
  perform public.tally_apply_batch(current_setting('t.conn')::uuid, '{"cursors": {"voucher": 10}}');
  assert (select last_alter_id from public.tally_sync_cursors
           where connection_id = current_setting('t.conn')::uuid and object_type = 'voucher') = 900,
    'cursor moved backwards';

  -- 6. Deleted in Tally: voided, logged.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["V-2117"]}');
  assert (v_counts ->> 'invoices_voided')::int = 1, format('voided: %s', v_counts);
  assert (select status from public.invoices where source_ref = 'V-2117#INV-2117') = 'void', 'invoice not void';
  assert exists (select 1 from public.activity_log where title = 'INV-2117 removed in Tally'), 'void not logged';

  -- A voucher with two bills voids both.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["V-MULTI"]}');
  assert (v_counts ->> 'invoices_voided')::int = 2, format('multi-bill void: %s', v_counts);

  -- Reinstated in Tally: the void Tally caused is undone.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', 'V-MULTI#A-1', 'party_name', 'Northline Creative', 'invoice_number', 'A-1',
                         'amount', '300.00', 'issue_date', '2026-06-02', 'due_date', '2026-07-02'),
      jsonb_build_object('source_ref', 'V-MULTI#A-2', 'party_name', 'Northline Creative', 'invoice_number', 'A-2',
                         'amount', '400.00', 'issue_date', '2026-06-02', 'due_date', '2026-07-02'))));
  assert (v_counts ->> 'invoices_restored')::int = 2, format('restored: %s', v_counts);
  assert (select status from public.invoices where source_ref = 'V-MULTI#A-1') = 'open', 'not reopened';

  -- A bill taken off a voucher that is still there is voided; the other stays.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', 'V-MULTI#A-1', 'party_name', 'Northline Creative', 'invoice_number', 'A-1',
                         'amount', '300.00', 'issue_date', '2026-06-02', 'due_date', '2026-07-02')),
    'projected', jsonb_build_array('V-MULTI')));
  assert (v_counts ->> 'invoices_voided')::int = 1, format('dropped bill: %s', v_counts);
  assert (select status from public.invoices where source_ref = 'V-MULTI#A-2') = 'void', 'dropped bill not void';
  assert (select status from public.invoices where source_ref = 'V-MULTI#A-1') = 'open', 'kept bill voided';

  -- A cancelled receipt no longer counts as received.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["R-1"]}');
  assert (v_counts ->> 'payments_removed')::int = 1, format('payments_removed: %s', v_counts);
  assert not exists (select 1 from public.payments where source_ref = 'R-1#INV-2117'), 'cancelled receipt kept';
end $$;
reset role;

-- 7. Write-back: a member asks for a payment to go to Tally, an owner approves
-- it, and the receipt coming back links to that payment instead of creating
-- a second one.
do $$
declare v_inv uuid; v_pay uuid; v_manual uuid;
begin
  select id into v_inv from public.invoices where source_ref = 'V-2088';
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on, reference)
  values (current_setting('t.org')::uuid, v_inv, 50000, 'INR', '2026-11-25', 'UTR 4417') returning id into v_pay;
  perform set_config('t.pay', v_pay::text, false);
  -- A payment on an invoice that didn't come from Tally can't be posted there.
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on)
  select i.org_id, i.id, 1, 'INR', '2026-11-25' from public.invoices i
   where i.org_id = current_setting('t.org')::uuid and i.invoice_number = 'CASH-1'
  returning id into v_manual;
  assert v_manual is not null, 'no manual payment fixture';
  perform set_config('t.manual_pay', v_manual::text, false);
  -- The company the first sync pinned; approval binds writes to it.
  -- A note from the server (here, the pinned company) isn't a sign of life.
  update public.tally_connections set last_seen_at = '2026-01-01' where id = current_setting('t.conn')::uuid;
  perform public.tally_note_connection(current_setting('t.conn')::uuid,
    '{"tally_company_guid": "CO-1", "tally_company_name": "Meridian Traders"}');
  assert (select last_seen_at from public.tally_connections where id = current_setting('t.conn')::uuid)
       = '2026-01-01', 'a server note marked the connector as seen';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$
declare v_write uuid;
begin
  v_write := public.tally_queue_receipt(current_setting('t.pay')::uuid, ' HDFC Bank ');
  perform set_config('t.write', v_write::text, false);
  assert (select status from public.tally_writes where id = v_write) = 'awaiting_approval', 'not awaiting approval';
  assert (select payload from public.tally_writes where id = v_write) = jsonb_build_object(
    'date', '2026-11-25', 'party_ledger', 'Patel & Sons', 'deposit_ledger', 'HDFC Bank',
    'bill_reference', 'INV-2088', 'amount', '50000.00', 'narration', 'Settle Swiftly UTR 4417'),
    format('payload: %s', (select payload from public.tally_writes where id = v_write));
  begin
    perform public.tally_queue_receipt(current_setting('t.pay')::uuid, 'HDFC Bank');
    raise exception 'queued the same payment twice';
  exception when raise_exception then
    if sqlerrm <> 'write_exists' then raise; end if;
  end;
  begin
    perform public.tally_queue_receipt(current_setting('t.manual_pay')::uuid, 'HDFC Bank');
    raise exception 'queued a payment on a non-Tally invoice';
  exception when raise_exception then
    if sqlerrm <> 'invoice_not_from_tally' then raise; end if;
  end;
  begin
    perform public.tally_approve_write(v_write);
    raise exception 'member approved a write';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.tally_approve_write(current_setting('t.write')::uuid);
reset role;

-- The sync job claims it (once, and only for the approved company), marks it
-- sent, and the next pull reads it back with the marker.
set role service_role;
do $$ begin
  assert (select tally_company_guid from public.tally_writes where id = current_setting('t.write')::uuid) = 'CO-1',
    'write not bound to the company';
  assert public.tally_claim_write(current_setting('t.write')::uuid, 'CO-2') is null, 'claimed for another company';
  assert public.tally_claim_write(current_setting('t.write')::uuid, 'CO-1') = 'queued', 'first claim';
  assert public.tally_claim_write(current_setting('t.write')::uuid, 'CO-1') is null, 'claimed twice';
  perform public.tally_set_write_status(current_setting('t.write')::uuid, 'sent');
  assert (select attempts from public.tally_writes where id = current_setting('t.write')::uuid) = 1, 'attempts';
  perform set_config('t.marker',
    (select marker::text from public.tally_writes where id = current_setting('t.write')::uuid), false);
end $$;
reset role;

set role service_role;
do $$
declare v_counts jsonb;
begin
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'payments', jsonb_build_array(jsonb_build_object(
      'source_ref', 'R-77#INV-2088', 'party_name', 'Patel & Sons', 'invoice_number', 'INV-2088',
      'amount', '50000.00', 'paid_on', '2026-11-25', 'reference', '', 'method', 'Receipt',
      'write_marker', current_setting('t.marker')))));
  assert (v_counts ->> 'payments_linked')::int = 1, format('payments_linked: %s', v_counts);
  assert (v_counts ->> 'payments_created')::int = 0, format('duplicate payment: %s', v_counts);
  assert (select status from public.tally_writes where id = current_setting('t.write')::uuid) = 'confirmed',
    'write not confirmed';
  assert (select source_ref from public.payments where id = current_setting('t.pay')::uuid) = 'R-77#INV-2088',
    'payment not linked';

  -- A second voucher carrying the same marker is a duplicate, not a payment.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'payments', jsonb_build_array(jsonb_build_object(
      'source_ref', 'R-78#INV-2088', 'party_name', 'Patel & Sons', 'invoice_number', 'INV-2088',
      'amount', '50000.00', 'paid_on', '2026-11-25', 'reference', '', 'method', 'Receipt',
      'write_marker', current_setting('t.marker')))));
  assert (v_counts ->> 'payments_created')::int = 0, format('duplicate marker imported: %s', v_counts);
  assert jsonb_array_length(v_counts -> 'skipped') = 1, format('duplicate marker not reported: %s', v_counts);

  -- Cancelling our own receipt in Tally keeps the payment recorded here.
  v_counts := public.tally_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["R-77"]}');
  assert (v_counts ->> 'payments_removed')::int = 1, format('own receipt: %s', v_counts);
  assert (select source from public.payments where id = current_setting('t.pay')::uuid) = 'manual',
    'own receipt not unlinked';
end $$;
reset role;

-- 8. Disconnecting stops the token and any further batch.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.tally_disconnect(current_setting('t.org')::uuid);
reset role;
set role service_role;
do $$ begin
  assert not exists (select 1 from public.tally_connection_for_token(repeat('1', 64))), 'revoked token still resolves';
  perform public.tally_apply_batch(current_setting('t.conn')::uuid, '{}');
  raise exception 'batch applied after disconnect';
exception when raise_exception then
  if sqlerrm <> 'connection_revoked' then raise; end if;
end $$;
reset role;

-- 9. Pairing again retires the live connection and says which one it was.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.tally_create_pairing_code(current_setting('t.org')::uuid, repeat('b', 64), now() + interval '10 minutes');
reset role;
set role service_role;
do $$
declare v_first uuid; v_row record;
begin
  select connection_id into v_first
    from public.tally_redeem_pairing_code(repeat('b', 64), repeat('3', 64), 'PC-2', '0.1.0');
  perform set_config('t.conn2', v_first::text, false);
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.tally_create_pairing_code(current_setting('t.org')::uuid, repeat('c', 64), now() + interval '10 minutes');
reset role;
set role service_role;
do $$
declare v_row record;
begin
  select * into v_row from public.tally_redeem_pairing_code(repeat('c', 64), repeat('4', 64), 'PC-3', '0.1.0');
  assert v_row.replaced_connection_id = current_setting('t.conn2')::uuid, 'replaced connection not returned';
  assert not exists (select 1 from public.tally_connection_for_token(repeat('3', 64))), 'old token still resolves';
  assert (select connection_id from public.tally_connection_for_token(repeat('4', 64))) = v_row.connection_id,
    'new token does not resolve';
end $$;
reset role;

\echo 'tally.test.sql: all checks passed'
