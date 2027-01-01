-- Checks for allocating one payment across a client's invoices with TDS and
-- part payments, and for the invoice status that follows it
-- (20270101120000_payment_allocation_status.sql). Run against the scratch
-- database that `apply.sh` builds:
--   psql -d ss_local -v ON_ERROR_STOP=1 -f payment-allocation.test.sql
-- Each block raises (and the run stops) on the first broken expectation.

\set QUIET on
set client_min_messages = warning;
set plpgsql.check_asserts = on;

-- Fixture: one owner, one client with three open invoices, one void invoice,
-- and one invoice already marked paid outside Settle Swiftly.
do $$
declare
  v_owner uuid; v_org uuid; v_acc uuid;
  v_a uuid; v_b uuid; v_c uuid; v_void uuid; v_marked uuid;
begin
  insert into auth.users (email) values ('pa-owner@example.com') returning id into v_owner;
  insert into public.orgs (name, created_by) values ('Alloc A', v_owner) returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, v_owner, 'owner')
  on conflict do nothing;
  insert into public.accounts (org_id, name) values (v_org, 'Harbour') returning id into v_acc;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'A-1', 66000, '2026-10-01', '2026-10-31') returning id into v_a;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'A-2', 50000, '2026-11-01', '2026-11-30') returning id into v_b;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date)
  values (v_org, v_acc, 'A-3', 30000, '2026-12-01', '2026-12-31') returning id into v_c;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date, status)
  values (v_org, v_acc, 'A-4', 1000, '2026-12-01', '2026-12-31', 'void') returning id into v_void;
  insert into public.invoices (org_id, account_id, invoice_number, amount, issue_date, due_date, status)
  values (v_org, v_acc, 'A-5', 2000, '2026-12-01', '2026-12-31', 'paid') returning id into v_marked;
  perform set_config('t.owner', v_owner::text, false);
  perform set_config('t.org', v_org::text, false);
  perform set_config('t.acc', v_acc::text, false);
  perform set_config('t.a', v_a::text, false);
  perform set_config('t.b', v_b::text, false);
  perform set_config('t.c', v_c::text, false);
  perform set_config('t.void', v_void::text, false);
  perform set_config('t.marked', v_marked::text, false);
end $$;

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

-- `rows` is [[invoice setting, cash paise, tds paise], ...].
create function pg_temp.apply(p_event text, p_rows jsonb) returns text language plpgsql as $$
declare
  v_alloc jsonb := '[]'::jsonb;
  v_row jsonb;
  v text;
begin
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_alloc := v_alloc || jsonb_build_object(
      'invoice_id', current_setting(v_row ->> 0),
      'amount_paise', (v_row ->> 1)::bigint,
      'tds_paise', (v_row ->> 2)::bigint);
  end loop;
  select public.payment_apply_event(current_setting('t.org')::uuid,
    current_setting(p_event)::uuid, current_setting('t.acc')::uuid, v_alloc) into v;
  return v;
end $$;

create function pg_temp.status(p_invoice text) returns text language sql as $$
  select status::text from public.invoices where id = current_setting(p_invoice)::uuid
$$;
create function pg_temp.balance(p_invoice text) returns numeric language sql as $$
  select balance from public.v_invoice_aging where invoice_id = current_setting(p_invoice)::uuid
$$;
grant execute on all functions in schema pg_temp to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', current_setting('t.owner'), false);

-- ₹1,00,000 arrives from the client.
select set_config('t.event', public.payment_record(current_setting('t.org')::uuid,
  current_setting('t.acc')::uuid, 10000000, '2026-12-20', 'UTR-ALLOC')::text, false);

-- 1. A void invoice can't take money, and nothing is written.
select pg_temp.fails(format('select pg_temp.apply(%L, %L::jsonb)', 't.event',
  '[["t.a", 100, 0], ["t.void", 100, 0]]'), 'payment_invoice_not_open');
do $$ begin
  assert (select count(*) from public.payments) = 0, 'a rejected apply left rows';
  assert pg_temp.status('t.a') = 'open', 'a rejected apply moved a status';
end $$;

-- 2. One payment across two invoices: A-1 settled by cash + TDS, A-2 part paid.
--    ₹10,600 of the cash is left over, so the payment waits for the rest.
do $$ declare v text; begin
  v := pg_temp.apply('t.event', '[["t.a", 5940000, 660000], ["t.b", 3000000, 0]]');
  assert v = 'needs_review', 'status ' || v;
  assert pg_temp.balance('t.a') = 0, 'TDS not counted on A-1';
  assert pg_temp.status('t.a') = 'paid', 'A-1 is ' || pg_temp.status('t.a');
  assert pg_temp.balance('t.b') = 20000, 'A-2 balance ' || pg_temp.balance('t.b');
  assert pg_temp.status('t.b') = 'partially_paid', 'A-2 is ' || pg_temp.status('t.b');
  assert pg_temp.status('t.c') = 'open', 'A-3 moved';
  assert (select applied_paise from public.money_events
           where id = current_setting('t.event')::uuid) = 8940000, 'applied_paise';
  -- TDS is never taken out of the cash that arrived.
  assert (select sum(amount) from public.payments) = 89400, 'cash recorded';
  assert (select sum(tds_amount) from public.payments) = 6600, 'TDS recorded';
end $$;

-- 3. The rest can't go over what is left, then goes on A-3 and finishes the payment.
select pg_temp.fails(format('select pg_temp.apply(%L, %L::jsonb)', 't.event',
  '[["t.c", 1060001, 0]]'), 'payment_over_applied');
do $$ declare v text; begin
  v := pg_temp.apply('t.event', '[["t.c", 1060000, 0]]');
  assert v = 'applied', 'status ' || v;
  assert pg_temp.status('t.c') = 'partially_paid', 'A-3 is ' || pg_temp.status('t.c');
  assert pg_temp.balance('t.c') = 19400, 'A-3 balance ' || pg_temp.balance('t.c');
end $$;

-- 4. Reversing the payment reopens every invoice it touched.
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, false);
do $$ begin
  assert pg_temp.status('t.a') = 'open', 'A-1 is ' || pg_temp.status('t.a');
  assert pg_temp.status('t.b') = 'open', 'A-2 is ' || pg_temp.status('t.b');
  assert pg_temp.status('t.c') = 'open', 'A-3 is ' || pg_temp.status('t.c');
  assert pg_temp.balance('t.a') = 66000, 'A-1 not reopened';
end $$;

-- 5. Money on an invoice already marked paid elsewhere doesn't lower its status.
do $$ declare v text; begin
  v := pg_temp.apply('t.event', '[["t.marked", 50000, 0]]');
  assert pg_temp.status('t.marked') = 'paid', 'A-5 lowered to ' || pg_temp.status('t.marked');
end $$;
select public.payment_reverse(current_setting('t.org')::uuid, current_setting('t.event')::uuid, false);

-- 6. A row the books write (no money event) leaves the status to the books.
reset role;
insert into public.payments (org_id, invoice_id, amount, currency, paid_on)
values (current_setting('t.org')::uuid, current_setting('t.b')::uuid, 100, 'INR', '2026-12-21');
do $$ begin
  assert pg_temp.status('t.b') = 'open', 'a books row moved A-2 to ' || pg_temp.status('t.b');
end $$;

\echo 'payment-allocation.test.sql: all checks passed'
