-- Checks for the Zoho Books migration, run against the scratch database that
-- `apply.sh` builds:  psql -d ss_local -v ON_ERROR_STOP=1 -f zoho.test.sql
-- Each block raises (and the run stops) on the first broken expectation.

\set QUIET on
set client_min_messages = warning;
-- ASSERT is skipped when this is off, which would pass every check unseen.
set plpgsql.check_asserts = on;

-- Fixture: an owner, a plain member, an org, and a manual account + invoice
-- that existed before Zoho Books was connected.
do $$
declare
  v_owner uuid; v_member uuid; v_org uuid; v_acc uuid;
begin
  insert into auth.users (email) values ('zowner@example.com') returning id into v_owner;
  insert into auth.users (email) values ('zmember@example.com') returning id into v_member;
  insert into public.orgs (name, created_by) values ('Lakeview Studio', v_owner) returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, v_owner, 'owner'), (v_org, v_member, 'member');
  insert into public.accounts (org_id, name) values (v_org, 'Bluepeak Media LLP') returning id into v_acc;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'INV-000112', 50000, '2026-10-01', '2026-10-31');
  perform set_config('t.owner', v_owner::text, false);
  perform set_config('t.member', v_member::text, false);
  perform set_config('t.org', v_org::text, false);
end $$;

-- 1. Only owners and admins start a connect; members can't read tokens or
--    call server-only functions.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  perform public.zoho_begin_connect(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');
  raise exception 'member started a connect';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;
do $$ begin
  perform public.zoho_apply_batch(gen_random_uuid(), '{}');
  raise exception 'authenticated could call zoho_apply_batch';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.zoho_begin_connect(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');
do $$ begin
  perform public.zoho_begin_connect(current_setting('t.org')::uuid, repeat('b', 64), now() + interval '1 day');
  raise exception 'a day-long state was accepted';
exception when raise_exception then
  if sqlerrm <> 'expiry_too_long' then raise; end if;
end $$;
reset role;

-- 2. Finishing: the state works once; the org is chosen once.
set role service_role;
do $$
declare v_conn uuid; v_org uuid; v_locked boolean;
begin
  select connection_id, org_id into v_conn, v_org
    from public.zoho_finish_connect(repeat('a', 64), 'in', 'v1.rt', 'v1.at', now() + interval '1 hour',
                                    'ZohoBooks.invoices.READ');
  assert v_org = current_setting('t.org')::uuid, 'connected to the wrong org';
  perform set_config('t.conn', v_conn::text, false);
  begin
    perform public.zoho_finish_connect(repeat('a', 64), 'in', 'v1.x', null, null, '');
    raise exception 'state used twice';
  exception when raise_exception then
    if sqlerrm <> 'state_invalid' then raise; end if;
  end;
  perform public.zoho_set_organization(v_conn, '60012345678', 'Lakeview Studio', 'inr');
  begin
    perform public.zoho_set_organization(v_conn, '60099999999', 'Another company', 'INR');
    raise exception 'organisation switched after it was set';
  exception when raise_exception then
    if sqlerrm <> 'organization_locked' then raise; end if;
  end;
  v_locked := public.zoho_try_lock(v_conn, 60);
  assert v_locked, 'first lock refused';
  v_locked := public.zoho_try_lock(v_conn, 60);
  assert not v_locked, 'second lock granted while the first is held';
  perform public.zoho_unlock(v_conn, 3, null);
  v_locked := public.zoho_try_lock(v_conn, 60);
  assert v_locked, 'lock not released';
  perform public.zoho_unlock(v_conn, 2, null);
  assert (select api_calls_today from public.zoho_connections where id = v_conn) = 5, 'api calls not counted';
end $$;
reset role;

-- Members see the connection's status but not its tokens.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  assert (select zoho_org_name from public.zoho_connections) = 'Lakeview Studio', 'status not readable';
  begin
    perform refresh_token_enc from public.zoho_connections;
    raise exception 'member read the refresh token';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- 3. First batch: a contact links the manual account; an invoice links the
--    manual invoice; others are created, with "settled" turned into a payment.
set role service_role;
do $$
declare v_counts jsonb; v_batch jsonb;
begin
  v_batch := jsonb_build_object(
    'accounts', jsonb_build_array(
      jsonb_build_object('source_ref', '1001', 'name', 'Bluepeak Media LLP', 'term_days', 45,
                         'email', 'AP@bluepeak.example', 'phone', '+91 98450 11111', 'contact_person', 'Ritu Shah'),
      jsonb_build_object('source_ref', '1002', 'name', 'Orchid Hotels', 'term_days', 30, 'phone', '080 4100 2200')
    ),
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '9001', 'customer_ref', '1001', 'customer_name', 'Bluepeak Media LLP',
                         'invoice_number', 'INV-000112', 'issue_date', '2026-10-01', 'due_date', '2026-11-15',
                         'amount', '59000.00', 'currency', 'INR', 'settled', '20000.00',
                         'last_payment_date', '2026-11-20', 'status', 'partially_paid'),
      jsonb_build_object('source_ref', '9002', 'customer_ref', '1002', 'customer_name', 'Orchid Hotels',
                         'invoice_number', 'INV-000118', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '118000.00', 'currency', 'INR', 'settled', '0', 'status', 'overdue'),
      -- Customer whose contact hasn't synced yet: created from the invoice.
      jsonb_build_object('source_ref', '9003', 'customer_ref', '1003', 'customer_name', 'Kestrel Labs',
                         'invoice_number', 'INV-000121', 'issue_date', '2026-11-10', 'due_date', '2026-11-25',
                         'amount', '2400.00', 'currency', 'USD', 'settled', '2400.00',
                         'last_payment_date', '2026-11-24', 'status', 'paid'),
      jsonb_build_object('source_ref', '9004', 'customer_ref', '1002', 'customer_name', 'Orchid Hotels',
                         'invoice_number', 'INV-000122', 'issue_date', '2026-11-12', 'due_date', '2026-12-12',
                         'amount', '5000.00', 'currency', 'INR', 'settled', '0', 'status', 'draft')
    ),
    'cursors', jsonb_build_object(
      'contacts', jsonb_build_object('modified_since', '2026-12-04T10:00:00+0530', 'backfill', null),
      'invoices', jsonb_build_object('modified_since', '2026-12-04T10:05:00+0530', 'backfill', jsonb_build_object('phase', 'recent', 'page', 2))
    )
  );
  perform set_config('t.batch1', v_batch::text, false);
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, v_batch);
  assert (v_counts ->> 'accounts_linked')::int = 1, format('accounts_linked: %s', v_counts);
  assert (v_counts ->> 'accounts_created')::int = 2, format('accounts_created: %s', v_counts);
  assert (v_counts ->> 'invoices_linked')::int = 1, format('invoices_linked: %s', v_counts);
  assert (v_counts ->> 'invoices_created')::int = 2, format('invoices_created: %s', v_counts);
  assert (v_counts ->> 'settled_changed')::int = 2, format('settled_changed: %s', v_counts);
  assert (v_counts ->> 'contacts_created')::int = 2, format('contacts_created: %s', v_counts);
  assert (select not c.channel_email from public.contacts c join public.accounts a on a.id = c.account_id where a.source_ref = '1002'),
    'phone-only contact has email switched on';

  assert (select amount from public.invoices where source_ref = '9001') = 59000, 'Zoho amount not taken';
  assert (select term_days from public.accounts where source_ref = '1001') = 45, 'terms not taken';
  assert (select c.name from public.contacts c join public.accounts a on a.id = c.account_id where a.source_ref = '1001') = 'Ritu Shah',
    'contact person not used';
  assert not exists (select 1 from public.invoices where source_ref = '9004'), 'draft was imported';
  assert (select currency from public.invoices where source_ref = '9003') = 'USD', 'currency lost';
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '9001') = 20000,
    'settled not reflected in the balance';
  assert (select balance from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '9003') = 0,
    'paid invoice still has a balance';
  assert (select backfill from public.zoho_sync_cursors where object_type = 'invoices') = '{"phase": "recent", "page": 2}'::jsonb,
    'backfill cursor not stored';
end $$;

-- 4. The same batch again changes nothing.
do $$
declare v_counts jsonb;
begin
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, current_setting('t.batch1')::jsonb);
  assert v_counts - 'skipped' = jsonb_build_object(
    'accounts_created', 0, 'accounts_linked', 0, 'accounts_updated', 0, 'contacts_created', 0,
    'invoices_created', 0, 'invoices_linked', 0, 'invoices_updated', 0, 'invoices_voided', 0,
    'settled_changed', 0), format('rerun changed something: %s', v_counts);
end $$;

-- 5. Cursors never go back; a later payment in Zoho moves "settled"; void wins.
do $$
declare v_counts jsonb;
begin
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '9001', 'customer_ref', '1001', 'customer_name', 'Bluepeak Media LLP',
                         'invoice_number', 'INV-000112', 'issue_date', '2026-10-01', 'due_date', '2026-11-15',
                         'amount', '59000.00', 'currency', 'INR', 'settled', '59000.00',
                         'last_payment_date', '2026-12-03', 'status', 'paid'),
      jsonb_build_object('source_ref', '9003', 'customer_ref', '1003', 'customer_name', 'Kestrel Labs',
                         'invoice_number', 'INV-000121', 'issue_date', '2026-11-10', 'due_date', '2026-11-25',
                         'amount', '2400.00', 'currency', 'USD', 'settled', '0', 'status', 'void')
    ),
    'cursors', jsonb_build_object('invoices', jsonb_build_object('modified_since', '2026-12-01T00:00:00+0530'))
  ));
  assert (select modified_since from public.zoho_sync_cursors where object_type = 'invoices') = '2026-12-04T10:05:00+0530'::timestamptz,
    'cursor went backwards';
  assert (select backfill from public.zoho_sync_cursors where object_type = 'invoices') = '{"phase": "recent", "page": 2}'::jsonb,
    'backfill cleared by a batch that did not send it';
  assert (select balance from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '9001') = 0,
    'payment in Zoho not reflected';
  assert (select paid_on from public.payments where source_ref = '9001#settled') = '2026-12-03', 'paid_on not moved';
  assert (select status from public.invoices where source_ref = '9003') = 'void', 'void not applied';
  assert not exists (select 1 from public.payments where source_ref = '9003#settled'), 'settled row kept for a zero settled';
end $$;
reset role;

-- 6. Write-back: a member queues, an owner approves, the confirmed write links
--    our payment and the settled row shrinks so nothing is counted twice.
do $$
declare v_inv uuid; v_pay uuid; v_manual_inv uuid; v_manual_pay uuid;
begin
  select id into v_inv from public.invoices where source_ref = '9002';
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on, reference)
  values (current_setting('t.org')::uuid, v_inv, 40000, 'INR', '2026-12-04', 'UTR 88123') returning id into v_pay;
  perform set_config('t.pay', v_pay::text, false);

  insert into public.accounts (org_id, name) values (current_setting('t.org')::uuid, 'Walk-in Client') returning id into v_manual_inv;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (current_setting('t.org')::uuid, v_manual_inv, 'M-1', 100, '2026-11-01', '2026-11-30') returning id into v_manual_inv;
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on)
  values (current_setting('t.org')::uuid, v_manual_inv, 50, 'INR', '2026-12-01') returning id into v_manual_pay;
  perform set_config('t.manual_pay', v_manual_pay::text, false);
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$
declare v_write uuid;
begin
  v_write := public.zoho_queue_payment(current_setting('t.pay')::uuid, 'banktransfer');
  perform set_config('t.write', v_write::text, false);
  assert (select payload from public.zoho_writes where id = v_write) = jsonb_build_object(
    'customer_id', '1002', 'invoice_id', '9002', 'amount', '40000.00', 'date', '2026-12-04',
    'payment_mode', 'banktransfer', 'description', 'Recorded in Settle Swiftly. UTR 88123'),
    format('payload: %s', (select payload from public.zoho_writes where id = v_write));
  assert (select reference from public.zoho_writes where id = v_write) ~ '^SS-[0-9A-F]{12}$', 'reference format';
  begin
    perform public.zoho_queue_payment(current_setting('t.pay')::uuid, 'banktransfer');
    raise exception 'queued twice';
  exception when raise_exception then
    if sqlerrm <> 'write_exists' then raise; end if;
  end;
  begin
    perform public.zoho_queue_payment(current_setting('t.manual_pay')::uuid, 'cash');
    raise exception 'queued a payment on a non-Zoho invoice';
  exception when raise_exception then
    if sqlerrm <> 'invoice_not_from_zoho' then raise; end if;
  end;
  begin
    perform public.zoho_queue_payment(current_setting('t.pay')::uuid, 'bitcoin');
    raise exception 'accepted an unknown payment mode';
  exception when raise_exception then
    if sqlerrm <> 'payment_mode_invalid' then raise; end if;
  end;
  begin
    perform public.zoho_approve_write(v_write);
    raise exception 'member approved';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.zoho_approve_write(current_setting('t.write')::uuid);
reset role;

set role service_role;
do $$
declare v_counts jsonb;
begin
  -- Posted, outcome unclear, and it did land: Zoho shows 40,000 settled while
  -- our payment of 40,000 is still unlinked. Counted once, not twice.
  perform public.zoho_set_write_status(current_setting('t.write')::uuid, 'unknown', null, 'Bad gateway');
  perform public.zoho_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '9002', 'customer_ref', '1002', 'customer_name', 'Orchid Hotels',
                         'invoice_number', 'INV-000118', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '118000.00', 'currency', 'INR', 'settled', '40000.00',
                         'last_payment_date', '2026-12-04', 'status', 'partially_paid'))));
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '9002') = 40000,
    'an unknown write that landed is counted twice';

  perform public.zoho_set_write_status(current_setting('t.write')::uuid, 'confirmed', '7700001');
  assert (select source_ref from public.payments where id = current_setting('t.pay')::uuid) = 'payment:7700001',
    'payment not linked';
  assert (select attempts from public.zoho_writes where id = current_setting('t.write')::uuid) = 1,
    'one send counted as more than one attempt';
  assert not exists (
    select 1 from public.audit_log
     where table_name = 'public.zoho_connections'
       and (before ? 'refresh_token_enc' or after ? 'refresh_token_enc'
            or before ? 'access_token_enc' or after ? 'access_token_enc')
  ), 'token ciphertext copied into the audit log';
  -- Zoho now shows 40,000 settled on INV-000118: all of it is our payment.
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '9002', 'customer_ref', '1002', 'customer_name', 'Orchid Hotels',
                         'invoice_number', 'INV-000118', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '118000.00', 'currency', 'INR', 'settled', '40000.00',
                         'last_payment_date', '2026-12-04', 'status', 'partially_paid'))));
  assert not exists (select 1 from public.payments where source_ref = '9002#settled'), 'our payment counted twice';
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '9002') = 40000,
    'paid amount wrong after write-back';

  -- Zoho shows less settled than we posted: reported, not hidden.
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '9002', 'customer_ref', '1002', 'customer_name', 'Orchid Hotels',
                         'invoice_number', 'INV-000118', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '118000.00', 'currency', 'INR', 'settled', '0', 'status', 'overdue'))));
  assert jsonb_array_length(v_counts -> 'skipped') = 1, format('short settle not reported: %s', v_counts);
end $$;

-- 7. Reconcile: an invoice deleted in Zoho is voided and logged.
do $$
declare v_counts jsonb;
begin
  v_counts := public.zoho_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["9002"]}');
  assert (v_counts ->> 'invoices_voided')::int = 1, format('voided: %s', v_counts);
  assert (select status from public.invoices where source_ref = '9002') = 'void', 'not voided';
end $$;
reset role;

-- 8. Disconnect: owners only; tokens wiped; queued writes cancelled.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.zoho_disconnect(current_setting('t.org')::uuid);
reset role;
do $$ begin
  assert (select refresh_token_enc from public.zoho_connections where id = current_setting('t.conn')::uuid) = 'v1.revoked',
    'refresh token kept after disconnect';
  assert (select revoked_at from public.zoho_connections where id = current_setting('t.conn')::uuid) is not null, 'not revoked';
end $$;
-- A write cancelled before the worker got to it can't be claimed for sending.
do $$
declare v_cancelled uuid;
begin
  insert into public.zoho_writes (org_id, invoice_id, payment_id, payload, reference, status)
  select org_id, invoice_id, payment_id, payload, 'SS-0000000000C1', 'cancelled'
    from public.zoho_writes where id = current_setting('t.write')::uuid
  returning id into v_cancelled;
  assert not public.zoho_set_write_status(v_cancelled, 'unknown', null, 'Sending to Zoho Books.'),
    'claimed a cancelled write';
  assert (select status from public.zoho_writes where id = v_cancelled) = 'cancelled', 'cancelled write changed';
  assert not exists (
    select 1 from public.zoho_oauth_states where org_id = current_setting('t.org')::uuid and used_at is null
  ), 'consent left open after disconnect';
end $$;
set role service_role;
do $$ begin
  perform public.zoho_apply_batch(current_setting('t.conn')::uuid, '{}');
  raise exception 'applied a batch to a revoked connection';
exception when raise_exception then
  if sqlerrm <> 'connection_revoked' then raise; end if;
end $$;
reset role;

\echo 'zoho.test.sql: all checks passed'
