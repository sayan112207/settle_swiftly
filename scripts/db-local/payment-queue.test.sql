-- Checks for the payment queue migration, run against the scratch database that
-- `apply.sh` builds:  psql -d ss_local -v ON_ERROR_STOP=1 -f payment-queue.test.sql
-- Each block raises (and the run stops) on the first broken expectation.

\set QUIET on
set client_min_messages = warning;
set plpgsql.check_asserts = on;

-- Fixture: org A (owner, member) with a ₹1,18,000 invoice; org B beside it.
do $$
declare
  v_owner uuid; v_member uuid; v_other uuid; v_org uuid; v_org_b uuid;
  v_acc uuid; v_acc2 uuid; v_inv uuid; v_inv2 uuid;
begin
  insert into auth.users (email) values ('pq-owner@example.com') returning id into v_owner;
  insert into auth.users (email) values ('pq-member@example.com') returning id into v_member;
  insert into auth.users (email) values ('pq-other@example.com') returning id into v_other;
  insert into public.orgs (name, created_by) values ('Queue A', v_owner) returning id into v_org;
  insert into public.orgs (name, created_by) values ('Queue B', v_other) returning id into v_org_b;
  insert into public.org_members (org_id, user_id, role) values
    (v_org, v_owner, 'owner'), (v_org, v_member, 'member'), (v_org_b, v_other, 'owner')
  on conflict do nothing;
  insert into public.accounts (org_id, name) values (v_org, 'Meridian') returning id into v_acc;
  insert into public.accounts (org_id, name) values (v_org, 'Kestrel') returning id into v_acc2;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'INV-1', 118000, '2026-10-01', '2026-10-31') returning id into v_inv;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'INV-2', 500, '2026-10-01', '2026-10-31') returning id into v_inv2;
  perform set_config('t.owner', v_owner::text, false);
  perform set_config('t.member', v_member::text, false);
  perform set_config('t.other', v_other::text, false);
  perform set_config('t.org', v_org::text, false);
  perform set_config('t.org_b', v_org_b::text, false);
  perform set_config('t.acc', v_acc::text, false);
  perform set_config('t.acc2', v_acc2::text, false);
  perform set_config('t.inv', v_inv::text, false);
  perform set_config('t.inv2', v_inv2::text, false);
end $$;

-- Passes only when the statement raises an error containing `p_error`.
create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
declare
  v_message text;
begin
  begin
    execute p_sql;
  exception when others then
    v_message := sqlerrm;
  end;
  if v_message is null or position(p_error in v_message) = 0 then
    raise exception 'expected % but got %, from: %', p_error, coalesce(v_message, 'success'), p_sql;
  end if;
end $$;

create function pg_temp.apply(p_event text, p_invoice text, p_cash bigint, p_tds bigint)
returns text language sql as $$
  select format(
    'select public.payment_apply_event(%L, %L, %L, %L::jsonb)',
    current_setting('t.org'), current_setting(p_event), current_setting('t.acc'),
    jsonb_build_array(jsonb_build_object(
      'invoice_id', current_setting(p_invoice), 'amount_paise', p_cash, 'tds_paise', p_tds)))
$$;
grant execute on all functions in schema pg_temp to authenticated;

set role authenticated;

-- 1. A member can read but not add; nobody writes the tables directly.
select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
select pg_temp.fails(format('select public.payment_record(%L, %L, 100, %L, %L)',
  current_setting('t.org'), current_setting('t.acc'), '2026-12-01', 'X'), 'payment_forbidden');

select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select set_config('t.event', public.payment_record(current_setting('t.org')::uuid,
  current_setting('t.acc')::uuid, 10800000, '2026-12-01', 'UTR1')::text, false);
select pg_temp.fails(format('update public.money_events set applied_paise = 1'), 'permission denied');
select pg_temp.fails(format('delete from public.payments'), 'permission denied');

-- 2. Another organisation sees nothing and can't touch it, even naming our org.
select set_config('request.jwt.claim.sub', current_setting('t.other'), false);
do $$ begin
  assert (select count(*) from public.money_events) = 0, 'org B reads org A';
end $$;
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 100, 0), 'payment_forbidden');
select pg_temp.fails(format('select public.payment_dismiss(%L, %L, %L)',
  current_setting('t.org_b'), current_setting('t.event'), 'x'), 'payment_not_found');

select set_config('request.jwt.claim.sub', current_setting('t.member'), false);
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 100, 0), 'payment_forbidden');

-- 3. Caps: over the credit, over what is owed (cash + TDS), TDS alone, wrong client.
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 10800001, 0), 'payment_invalid_allocation');
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 10800000, 1000001), 'payment_over_outstanding');
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 0, 100), 'payment_invalid_allocation');
select pg_temp.fails(format(
  'select public.payment_apply_event(%L, %L, %L, %L::jsonb)', current_setting('t.org'),
  current_setting('t.event'), current_setting('t.acc2'),
  format('[{"invoice_id":"%s","amount_paise":1,"tds_paise":0}]', current_setting('t.inv'))),
  'payment_account_mismatch');
-- All or nothing: the second row is too big, so the first isn't kept.
select pg_temp.fails(format(
  'select public.payment_apply_event(%L, %L, %L, %L::jsonb)', current_setting('t.org'),
  current_setting('t.event'), current_setting('t.acc'),
  format('[{"invoice_id":"%s","amount_paise":100,"tds_paise":0},{"invoice_id":"%s","amount_paise":50001,"tds_paise":0}]',
    current_setting('t.inv'), current_setting('t.inv2'))), 'payment_over_outstanding');
do $$ begin
  assert (select count(*) from public.payments) = 0, 'a rejected apply left rows';
end $$;

-- 4. Cash + TDS settles the invoice everywhere the database works it out.
do $$ declare v text; begin
  execute pg_temp.apply('t.event', 't.inv', 10800000, 1000000) into v;
  assert v = 'applied', 'status ' || v;
  assert (select balance from public.v_invoice_aging
           where invoice_id = current_setting('t.inv')::uuid) = 0, 'TDS not counted';
end $$;
select pg_temp.fails(pg_temp.apply('t.event', 't.inv2', 100, 0), 'payment_already_resolved');

-- 5. Reversing reopens it.
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, false);
do $$ begin
  assert (select balance from public.v_invoice_aging
           where invoice_id = current_setting('t.inv')::uuid) = 118000, 'not reopened';
  assert (select status from public.money_events
           where id = current_setting('t.event')::uuid) = 'reversed', 'not reversed';
end $$;

-- 6. Part applied stays in review; the rest can be kept; dismiss is then refused.
do $$ declare v text; begin
  execute pg_temp.apply('t.event', 't.inv2', 50000, 0) into v;
  assert v = 'needs_review', 'status ' || v;
end $$;
select pg_temp.fails(format('select public.payment_dismiss(%L, %L, %L)',
  current_setting('t.org'), current_setting('t.event'), 'x'), 'payment_already_resolved');
select pg_temp.fails(pg_temp.apply('t.event', 't.inv2', 100, 0), 'payment_already_on_invoice');
select public.payment_keep_on_account(current_setting('t.org')::uuid, current_setting('t.event')::uuid);
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, false);

-- 7. A receipt waiting for approval is cancelled by a reversal; one that may be
--    in the books needs a yes first.
do $$ declare v text; begin
  execute pg_temp.apply('t.event', 't.inv', 10800000, 0) into v;
end $$;
reset role;
insert into public.tally_writes (org_id, kind, invoice_id, payment_id, payload, status, tally_company_guid)
select p.org_id, (enum_range(null::public.tally_write_kind))[1], p.invoice_id, p.id, '{}', 'queued', 'co'
  from public.payments p where p.money_event_id = current_setting('t.event')::uuid;
set role authenticated;
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, false);
do $$ begin
  assert (select count(*) from public.tally_writes where status = 'cancelled') = 1,
    'a queued receipt would still go to Tally';
end $$;
do $$ declare v text; begin
  execute pg_temp.apply('t.event', 't.inv', 10800000, 0) into v;
end $$;
reset role;
insert into public.tally_writes (org_id, kind, invoice_id, payment_id, payload, status, tally_company_guid)
select p.org_id, (enum_range(null::public.tally_write_kind))[1], p.invoice_id, p.id, '{}', 'confirmed', 'co'
  from public.payments p where p.money_event_id = current_setting('t.event')::uuid;
set role authenticated;
select pg_temp.fails(format('select public.payment_reverse(%L, %L, false)',
  current_setting('t.org'), current_setting('t.event')), 'posted_to_books');
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, true);

-- 8. Dismiss needs a reason, and ends it.
select pg_temp.fails(format('select public.payment_dismiss(%L, %L, %L)',
  current_setting('t.org'), current_setting('t.event'), '  '), 'payment_reason_required');
select public.payment_dismiss(current_setting('t.org')::uuid, current_setting('t.event')::uuid, 'Refunded');
select pg_temp.fails(pg_temp.apply('t.event', 't.inv', 100, 0), 'payment_already_resolved');
reset role;

\echo 'payment-queue.test.sql: all checks passed'
