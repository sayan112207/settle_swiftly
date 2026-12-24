-- Checks for the QuickBooks Online migration, run against the scratch database
-- that `apply.sh` builds:  psql -d ss_local -v ON_ERROR_STOP=1 -f quickbooks.test.sql
-- Each block raises (and the run stops) on the first broken expectation.

\set QUIET on
set client_min_messages = warning;
-- ASSERT is skipped when this is off, which would pass every check unseen.
set plpgsql.check_asserts = on;

-- Fixture: an owner, a plain member, an org, and a manual account + invoice
-- that existed before QuickBooks was connected.
do $$
declare
  v_owner uuid; v_member uuid; v_org uuid; v_acc uuid;
begin
  insert into auth.users (email) values ('qowner@example.com') returning id into v_owner;
  insert into auth.users (email) values ('qmember@example.com') returning id into v_member;
  insert into public.orgs (name, created_by) values ('Harbor Freight Co', v_owner) returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, v_owner, 'owner'), (v_org, v_member, 'member');
  insert into public.accounts (org_id, name) values (v_org, 'Bluepeak Media LLC') returning id into v_acc;
  insert into public.invoices (org_id, account_id, invoice_number, amount, currency, issue_date, due_date)
  values (v_org, v_acc, '1037', 500, 'USD', '2026-10-01', '2026-10-31');
  perform set_config('t.owner', v_owner::text, false);
  perform set_config('t.member', v_member::text, false);
  perform set_config('t.org', v_org::text, false);
end $$;

-- 1. Only owners and admins start a connect; members can't call server-only
--    functions.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  perform public.quickbooks_begin_connect(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');
  raise exception 'member started a connect';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;
do $$ begin
  perform public.quickbooks_apply_batch(gen_random_uuid(), '{}');
  raise exception 'authenticated could call quickbooks_apply_batch';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.quickbooks_store_tokens(gen_random_uuid(), 'v1.a', 'v1.b', null, 'v1.c', null);
  raise exception 'authenticated could call quickbooks_store_tokens';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.quickbooks_begin_connect(current_setting('t.org')::uuid, repeat('a', 64), now() + interval '10 minutes');
do $$ begin
  perform public.quickbooks_begin_connect(current_setting('t.org')::uuid, repeat('b', 64), now() + interval '1 day');
  raise exception 'a day-long state was accepted';
exception when raise_exception then
  if sqlerrm <> 'expiry_too_long' then raise; end if;
end $$;
reset role;

-- 2. Finishing: the state works once; the home currency is set once; the
--    lease holds; a refresh that lost the race doesn't overwrite the winner.
set role service_role;
do $$
declare v_conn uuid; v_org uuid; v_ok boolean;
begin
  select connection_id, org_id into v_conn, v_org
    from public.quickbooks_finish_connect(repeat('a', 64), 'sandbox', '9341455000000001', 'v1.rt1',
                                          now() + interval '100 days', 'v1.at1', now() + interval '1 hour',
                                          'com.intuit.quickbooks.accounting');
  assert v_org = current_setting('t.org')::uuid, 'connected to the wrong org';
  perform set_config('t.conn', v_conn::text, false);
  begin
    perform public.quickbooks_finish_connect(repeat('a', 64), 'sandbox', '9341455000000001', 'v1.x', null, null, null, '');
    raise exception 'state used twice';
  exception when raise_exception then
    if sqlerrm <> 'state_invalid' then raise; end if;
  end;
  perform public.quickbooks_set_company(v_conn, 'Harbor Freight Co', 'usd', false);
  begin
    perform public.quickbooks_set_company(v_conn, 'Harbor Freight Co', 'CAD', false);
    raise exception 'home currency changed after it was set';
  exception when raise_exception then
    if sqlerrm <> 'currency_locked' then raise; end if;
  end;

  v_ok := public.quickbooks_store_tokens(v_conn, 'v1.rt1', 'v1.rt2', null, 'v1.at2', now() + interval '1 hour');
  assert v_ok, 'token refresh not stored';
  v_ok := public.quickbooks_store_tokens(v_conn, 'v1.rt1', 'v1.rt3', null, 'v1.at3', now() + interval '1 hour');
  assert not v_ok, 'a refresh from a stale token overwrote the newer one';
  assert (select refresh_token_enc from public.quickbooks_connections where id = v_conn) = 'v1.rt2', 'wrong refresh token kept';
  assert (select refresh_expires_at from public.quickbooks_connections where id = v_conn) > now() + interval '99 days',
    'refresh expiry dropped when Intuit sent none';

  v_ok := public.quickbooks_try_lock(v_conn, 60);
  assert v_ok, 'first lock refused';
  v_ok := public.quickbooks_try_lock(v_conn, 60);
  assert not v_ok, 'second lock granted while the first is held';
  perform public.quickbooks_unlock(v_conn, 3, '');
  v_ok := public.quickbooks_try_lock(v_conn, 60);
  assert v_ok, 'lock not released';
  perform public.quickbooks_unlock(v_conn, 2, '');
  assert (select api_calls_today from public.quickbooks_connections where id = v_conn) = 5, 'api calls not counted';
end $$;
reset role;

-- Members see the connection's status but not its tokens.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  assert (select company_name from public.quickbooks_connections) = 'Harbor Freight Co', 'status not readable';
  begin
    perform refresh_token_enc from public.quickbooks_connections;
    raise exception 'member read the refresh token';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- 3. First batch: a customer links the manual account; an invoice links the
--    manual invoice; others are created, "settled" becomes a payment, and the
--    payment dates date it.
set role service_role;
do $$
declare v_counts jsonb; v_batch jsonb;
begin
  v_batch := jsonb_build_object(
    'accounts', jsonb_build_array(
      jsonb_build_object('source_ref', '58', 'name', 'Bluepeak Media LLC', 'term_days', 45,
                         'email', 'AP@bluepeak.example', 'phone', '(415) 555-0101', 'contact_person', 'Ritu Shah'),
      jsonb_build_object('source_ref', '59', 'name', 'Orchid Hotels', 'term_days', 30, 'phone', '(415) 555-0199')
    ),
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '130', 'customer_ref', '58', 'customer_name', 'Bluepeak Media LLC',
                         'invoice_number', '1037', 'issue_date', '2026-10-01', 'due_date', '2026-11-15',
                         'amount', '590.00', 'currency', 'USD', 'settled', '200.00', 'status', 'open'),
      jsonb_build_object('source_ref', '131', 'customer_ref', '59', 'customer_name', 'Orchid Hotels',
                         'invoice_number', '1038', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '1180.00', 'currency', 'USD', 'settled', '0', 'status', 'open'),
      -- Customer that hasn't synced yet: created from the invoice.
      jsonb_build_object('source_ref', '132', 'customer_ref', '60', 'customer_name', 'Kestrel Labs',
                         'invoice_number', '1039', 'issue_date', '2026-11-10', 'due_date', '2026-11-25',
                         'amount', '240.00', 'currency', 'USD', 'settled', '240.00', 'status', 'open'),
      -- Voided before we ever saw it: not created.
      jsonb_build_object('source_ref', '133', 'customer_ref', '59', 'customer_name', 'Orchid Hotels',
                         'invoice_number', '1040', 'issue_date', '2026-11-12', 'due_date', '2026-12-12',
                         'amount', '0', 'currency', 'USD', 'settled', '0', 'status', 'void')
    ),
    'payment_dates', jsonb_build_array(
      jsonb_build_object('invoice_ref', '130', 'paid_on', '2026-11-20'),
      jsonb_build_object('invoice_ref', '132', 'paid_on', '2026-11-24'),
      jsonb_build_object('invoice_ref', '999', 'paid_on', '2026-11-24')
    ),
    'cursors', jsonb_build_object(
      'customers', jsonb_build_object('modified_since', '2026-12-04T10:00:00Z', 'backfill', null),
      'invoices', jsonb_build_object('modified_since', '2026-12-04T10:05:00Z', 'backfill', jsonb_build_object('phase', 'recent', 'page', 2))
    )
  );
  perform set_config('t.batch1', v_batch::text, false);
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, v_batch);
  assert (v_counts ->> 'accounts_linked')::int = 1, format('accounts_linked: %s', v_counts);
  assert (v_counts ->> 'accounts_created')::int = 2, format('accounts_created: %s', v_counts);
  assert (v_counts ->> 'invoices_linked')::int = 1, format('invoices_linked: %s', v_counts);
  assert (v_counts ->> 'invoices_created')::int = 2, format('invoices_created: %s', v_counts);
  assert (v_counts ->> 'contacts_created')::int = 2, format('contacts_created: %s', v_counts);
  assert (select not c.channel_email from public.contacts c join public.accounts a on a.id = c.account_id where a.source_ref = '59'),
    'phone-only contact has email switched on';

  assert (select amount from public.invoices where source_ref = '130') = 590, 'QuickBooks amount not taken';
  assert (select term_days from public.accounts where source_ref = '58') = 45, 'terms not taken';
  assert not exists (select 1 from public.invoices where source_ref = '133'), 'an invoice void on arrival was created';
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '130') = 200,
    'settled not reflected in the balance';
  assert (select balance from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '132') = 0,
    'paid invoice still has a balance';
  assert (select paid_on from public.payments where source_ref = '130#settled') = '2026-11-20', 'payment date not applied';
  assert (select backfill from public.quickbooks_sync_cursors where object_type = 'invoices') = '{"phase": "recent", "page": 2}'::jsonb,
    'backfill cursor not stored';
end $$;

-- 4. The same batch again changes nothing.
do $$
declare v_counts jsonb;
begin
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, current_setting('t.batch1')::jsonb);
  assert v_counts - 'skipped' = jsonb_build_object(
    'accounts_created', 0, 'accounts_linked', 0, 'accounts_updated', 0, 'contacts_created', 0,
    'invoices_created', 0, 'invoices_linked', 0, 'invoices_updated', 0, 'invoices_voided', 0,
    'settled_changed', 0), format('rerun changed something: %s', v_counts);
end $$;

-- 5. Cursors never go back; a later payment moves "settled" and its date, an
--    older payment date doesn't move it back; a QuickBooks void voids, keeps
--    the amount, and is undone when QuickBooks shows an amount again. A void
--    typed here stays.
do $$
declare v_counts jsonb;
begin
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '130', 'customer_ref', '58', 'customer_name', 'Bluepeak Media LLC',
                         'invoice_number', '1037', 'issue_date', '2026-10-01', 'due_date', '2026-11-15',
                         'amount', '590.00', 'currency', 'USD', 'settled', '590.00', 'status', 'open'),
      jsonb_build_object('source_ref', '132', 'customer_ref', '60', 'customer_name', 'Kestrel Labs',
                         'invoice_number', '1039', 'issue_date', '2026-11-10', 'due_date', '2026-11-25',
                         'amount', '0', 'currency', 'USD', 'settled', '0', 'status', 'void')
    ),
    'payment_dates', jsonb_build_array(
      jsonb_build_object('invoice_ref', '130', 'paid_on', '2026-12-03'),
      jsonb_build_object('invoice_ref', '130', 'paid_on', '2026-11-01')
    ),
    'cursors', jsonb_build_object('invoices', jsonb_build_object('modified_since', '2026-12-01T00:00:00Z'))
  ));
  assert (select modified_since from public.quickbooks_sync_cursors where object_type = 'invoices') = '2026-12-04T10:05:00Z'::timestamptz,
    'cursor went backwards';
  assert (select backfill from public.quickbooks_sync_cursors where object_type = 'invoices') = '{"phase": "recent", "page": 2}'::jsonb,
    'backfill cleared by a batch that did not send it';
  assert (select balance from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '130') = 0,
    'payment in QuickBooks not reflected';
  assert (select paid_on from public.payments where source_ref = '130#settled') = '2026-12-03', 'paid_on not moved forward';
  assert (select status from public.invoices where source_ref = '132') = 'void', 'void not applied';
  assert (select amount from public.invoices where source_ref = '132') = 240, 'amount lost on void';
  assert not exists (select 1 from public.payments where source_ref = '132#settled'), 'settled row kept on a void invoice';

  -- Un-voided in QuickBooks (a voided invoice edited back to an amount).
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '132', 'customer_ref', '60', 'customer_name', 'Kestrel Labs',
                         'invoice_number', '1039', 'issue_date', '2026-11-10', 'due_date', '2026-11-25',
                         'amount', '240.00', 'currency', 'USD', 'settled', '0', 'status', 'open'))));
  assert (select status from public.invoices where source_ref = '132') = 'open', 'QuickBooks un-void not applied';
  assert (select source_voided_at from public.invoices where source_ref = '132') is null, 'void marker kept';

  -- Voided here by a person: QuickBooks showing it open doesn't reopen it.
  update public.invoices set status = 'void' where source_ref = '131';
  perform public.quickbooks_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '131', 'customer_ref', '59', 'customer_name', 'Orchid Hotels',
                         'invoice_number', '1038', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '1180.00', 'currency', 'USD', 'settled', '0', 'status', 'open'))));
  assert (select status from public.invoices where source_ref = '131') = 'void', 'a void typed here was undone';
  update public.invoices set status = 'open' where source_ref = '131';
end $$;
reset role;

-- 6. Write-back: a member queues, an owner approves, the confirmed write links
--    our payment and the settled row shrinks so nothing is counted twice.
do $$
declare v_inv uuid; v_pay uuid; v_manual_inv uuid; v_manual_pay uuid; v_inr_pay uuid;
begin
  select id into v_inv from public.invoices where source_ref = '131';
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on, reference)
  values (current_setting('t.org')::uuid, v_inv, 400, 'USD', '2026-12-04', 'ACH 88123') returning id into v_pay;
  perform set_config('t.pay', v_pay::text, false);

  insert into public.accounts (org_id, name) values (current_setting('t.org')::uuid, 'Walk-in Client') returning id into v_manual_inv;
  insert into public.invoices (org_id, account_id, invoice_number, amount, currency, issue_date, due_date)
  values (current_setting('t.org')::uuid, v_manual_inv, 'M-1', 100, 'USD', '2026-11-01', '2026-11-30') returning id into v_manual_inv;
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on)
  values (current_setting('t.org')::uuid, v_manual_inv, 50, 'USD', '2026-12-01') returning id into v_manual_pay;
  perform set_config('t.manual_pay', v_manual_pay::text, false);
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$
declare v_write uuid;
begin
  v_write := public.quickbooks_queue_payment(current_setting('t.pay')::uuid, '3');
  perform set_config('t.write', v_write::text, false);
  assert (select payload from public.quickbooks_writes where id = v_write) = jsonb_build_object(
    'customer_id', '59', 'invoice_id', '131', 'amount', '400.00', 'date', '2026-12-04',
    'payment_method_id', '3', 'note', 'Recorded in Settle Swiftly. ACH 88123'),
    format('payload: %s', (select payload from public.quickbooks_writes where id = v_write));
  assert (select reference from public.quickbooks_writes where id = v_write) ~ '^SS-[0-9A-F]{12}$', 'reference format';
  begin
    perform public.quickbooks_queue_payment(current_setting('t.pay')::uuid, null);
    raise exception 'queued twice';
  exception when raise_exception then
    if sqlerrm <> 'write_exists' then raise; end if;
  end;
  begin
    perform public.quickbooks_queue_payment(current_setting('t.manual_pay')::uuid, null);
    raise exception 'queued a payment on a non-QuickBooks invoice';
  exception when raise_exception then
    if sqlerrm <> 'invoice_not_from_quickbooks' then raise; end if;
  end;
  begin
    perform public.quickbooks_queue_payment(current_setting('t.pay')::uuid, 'Cash');
    raise exception 'accepted a payment method that is not an id';
  exception when raise_exception then
    if sqlerrm <> 'payment_method_invalid' then raise; end if;
  end;
  begin
    perform public.quickbooks_approve_write(v_write);
    raise exception 'member approved';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.quickbooks_approve_write(current_setting('t.write')::uuid);
reset role;

set role service_role;
do $$
declare v_counts jsonb;
begin
  -- Posted, outcome unclear, and it did land: QuickBooks shows 400 settled
  -- while our payment of 400 is still unlinked. Counted once, not twice.
  assert public.quickbooks_set_write_status(current_setting('t.write')::uuid, 'unknown', null, 'Bad gateway'),
    'claim refused';
  perform public.quickbooks_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '131', 'customer_ref', '59', 'customer_name', 'Orchid Hotels',
                         'invoice_number', '1038', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '1180.00', 'currency', 'USD', 'settled', '400.00', 'status', 'open'))));
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '131') = 400,
    'an unknown write that landed is counted twice';

  perform public.quickbooks_set_write_status(current_setting('t.write')::uuid, 'confirmed', '177');
  assert (select source_ref from public.payments where id = current_setting('t.pay')::uuid) = 'payment:177',
    'payment not linked';
  assert (select attempts from public.quickbooks_writes where id = current_setting('t.write')::uuid) = 1,
    'one send counted as more than one attempt';
  assert not exists (
    select 1 from public.audit_log
     where table_name = 'public.quickbooks_connections'
       and (before ? 'refresh_token_enc' or after ? 'refresh_token_enc'
            or before ? 'access_token_enc' or after ? 'access_token_enc')
  ), 'token ciphertext copied into the audit log';
  assert not exists (select 1 from public.payments where source_ref = '131#settled'), 'our payment counted twice';
  assert (select amount_paid from public.v_invoice_aging v join public.invoices i on i.id = v.invoice_id where i.source_ref = '131') = 400,
    'paid amount wrong after write-back';

  -- QuickBooks shows less settled than we posted: reported, not hidden.
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, jsonb_build_object(
    'invoices', jsonb_build_array(
      jsonb_build_object('source_ref', '131', 'customer_ref', '59', 'customer_name', 'Orchid Hotels',
                         'invoice_number', '1038', 'issue_date', '2026-11-02', 'due_date', '2026-12-02',
                         'amount', '1180.00', 'currency', 'USD', 'settled', '0', 'status', 'open'))));
  assert jsonb_array_length(v_counts -> 'skipped') = 1, format('short settle not reported: %s', v_counts);
end $$;

-- 7. Reconcile: an invoice deleted in QuickBooks is voided and logged.
do $$
declare v_counts jsonb;
begin
  v_counts := public.quickbooks_apply_batch(current_setting('t.conn')::uuid, '{"voided": ["131"]}');
  assert (v_counts ->> 'invoices_voided')::int = 1, format('voided: %s', v_counts);
  assert (select status from public.invoices where source_ref = '131') = 'void', 'not voided';
end $$;
reset role;

-- 8. Reconnecting to another QuickBooks company is refused once invoices have
--    synced: ids are only unique within one company.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.quickbooks_begin_connect(current_setting('t.org')::uuid, repeat('c', 64), now() + interval '10 minutes');
reset role;
set role service_role;
do $$ begin
  perform public.quickbooks_finish_connect(repeat('c', 64), 'sandbox', '9341455000000002', 'v1.rt', null, 'v1.at',
                                           now() + interval '1 hour', 'com.intuit.quickbooks.accounting');
  raise exception 'connected a second company';
exception when raise_exception then
  if sqlerrm <> 'company_mismatch' then raise; end if;
end $$;
reset role;
do $$ begin
  assert (select revoked_at from public.quickbooks_connections where id = current_setting('t.conn')::uuid) is null,
    'a refused reconnect revoked the live connection';
end $$;

-- 9. Disconnect: owners only; tokens wiped; queued writes cancelled.
set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
do $$ begin
  perform public.quickbooks_disconnect(current_setting('t.org')::uuid);
  raise exception 'member disconnected';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select public.quickbooks_disconnect(current_setting('t.org')::uuid);
reset role;
do $$ begin
  assert (select refresh_token_enc from public.quickbooks_connections where id = current_setting('t.conn')::uuid) = 'v1.revoked',
    'refresh token kept after disconnect';
  assert (select revoked_at from public.quickbooks_connections where id = current_setting('t.conn')::uuid) is not null, 'not revoked';
end $$;
-- A write cancelled before the worker got to it can't be claimed for sending.
do $$
declare v_cancelled uuid;
begin
  insert into public.quickbooks_writes (org_id, connection_id, invoice_id, payment_id, payload, reference, status)
  select org_id, connection_id, invoice_id, payment_id, payload, 'SS-0000000000C1', 'cancelled'
    from public.quickbooks_writes where id = current_setting('t.write')::uuid
  returning id into v_cancelled;
  assert not public.quickbooks_set_write_status(v_cancelled, 'unknown', null, 'Sending to QuickBooks.'),
    'claimed a cancelled write';
  assert (select status from public.quickbooks_writes where id = v_cancelled) = 'cancelled', 'cancelled write changed';
  assert not exists (
    select 1 from public.quickbooks_oauth_states where org_id = current_setting('t.org')::uuid and used_at is null
  ), 'consent left open after disconnect';
end $$;
set role service_role;
do $$ begin
  perform public.quickbooks_apply_batch(current_setting('t.conn')::uuid, '{}');
  raise exception 'applied a batch to a revoked connection';
exception when raise_exception then
  if sqlerrm <> 'connection_revoked' then raise; end if;
end $$;
reset role;

\echo 'quickbooks.test.sql: all checks passed'
