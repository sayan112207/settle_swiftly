-- Proves public.payments is select-only for organisation members.
--
--   - a member reads their own org's payments
--   - a member of another org reads none of them
--   - direct insert, update and delete as a member are all denied
--   - a security definer function owned by the migration owner can still
--     insert (how PR #61's tally_apply_batch writes), and its row is readable
--
-- Run against a local database with every migration applied (`supabase start`,
-- which applies supabase/migrations). Never against a shared project.
--
--   psql "$LOCAL_DB_URL" -v ON_ERROR_STOP=1 -f scripts/db-local/payments-rls.test.sql
--
-- LOCAL_DB_URL for `supabase start` is
-- postgresql://postgres:postgres@127.0.0.1:54322/postgres
--
-- Everything runs in one transaction and is rolled back. Any failed check
-- raises an exception, so psql exits non-zero.

begin;

-- Fixtures, created as the migration owner (bypasses RLS).
insert into auth.users (id, aud, role, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated', 'member-a@example.test'),
  ('00000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'member-b@example.test');

insert into public.orgs (id, name) values
  ('10000000-0000-0000-0000-00000000000a', 'Org A'),
  ('10000000-0000-0000-0000-00000000000b', 'Org B');

insert into public.org_members (org_id, user_id, role) values
  ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'member'),
  ('10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'member');

insert into public.accounts (id, org_id, name) values
  ('20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'Acme A'),
  ('20000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', 'Acme B');

insert into public.invoices (id, org_id, account_id, invoice_number, amount, currency, due_date) values
  ('30000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a',
   '20000000-0000-0000-0000-00000000000a', 'INV-1', 1000.00, 'INR', current_date),
  ('30000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b',
   '20000000-0000-0000-0000-00000000000b', 'INV-1', 1000.00, 'INR', current_date);

insert into public.payments (id, org_id, invoice_id, amount, currency) values
  ('40000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a',
   '30000000-0000-0000-0000-00000000000a', 100.00, 'INR'),
  ('40000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b',
   '30000000-0000-0000-0000-00000000000b', 200.00, 'INR');

-- A security definer function standing in for tally_apply_batch. Created here,
-- as the migration owner, in a scratch schema that the rollback removes.
create schema payments_rls_test;
create function payments_rls_test.definer_insert(p_org uuid, p_invoice uuid, p_amount numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  insert into public.payments (org_id, invoice_id, amount, currency)
  values (p_org, p_invoice, p_amount, 'INR')
  returning id into v_id;
  return v_id;
end;
$$;
grant usage on schema payments_rls_test to authenticated;
grant execute on function payments_rls_test.definer_insert(uuid, uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- As member A (org A).
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);

do $$
declare n int;
begin
  select count(*) into n from public.payments;
  if n <> 1 then raise exception 'FAIL read: member A sees % payments, expected 1', n; end if;

  select count(*) into n from public.payments
   where org_id = '10000000-0000-0000-0000-00000000000b';
  if n <> 0 then raise exception 'FAIL isolation: member A sees % rows of org B', n; end if;
  raise notice 'PASS member reads own org only';
end $$;

do $$
begin
  begin
    insert into public.payments (org_id, invoice_id, amount, currency)
    values ('10000000-0000-0000-0000-00000000000a',
            '30000000-0000-0000-0000-00000000000a', 5.00, 'INR');
    raise exception 'FAIL insert: member insert was allowed';
  exception when insufficient_privilege then
    raise notice 'PASS direct insert denied';
  end;

  begin
    update public.payments set amount = 1.00
     where id = '40000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL update: member update was allowed';
  exception when insufficient_privilege then
    raise notice 'PASS direct update denied';
  end;

  begin
    delete from public.payments where id = '40000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL delete: member delete was allowed';
  exception when insufficient_privilege then
    raise notice 'PASS direct delete denied';
  end;
end $$;

-- The definer function still writes, and the new row is readable by the member.
do $$
declare v_id uuid; n int;
begin
  v_id := payments_rls_test.definer_insert(
    '10000000-0000-0000-0000-00000000000a',
    '30000000-0000-0000-0000-00000000000a', 25.00);
  select count(*) into n from public.payments where id = v_id;
  if n <> 1 then raise exception 'FAIL definer: inserted row not readable by its member'; end if;
  raise notice 'PASS security definer insert still works';
end $$;

-- ---------------------------------------------------------------------------
-- As member B (org B): reads only org B, and cannot see A's rows or the
-- definer-inserted one.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);

do $$
declare n int;
begin
  select count(*) into n from public.payments;
  if n <> 1 then raise exception 'FAIL isolation: member B sees % payments, expected 1', n; end if;
  select count(*) into n from public.payments
   where org_id = '10000000-0000-0000-0000-00000000000a';
  if n <> 0 then raise exception 'FAIL isolation: member B sees % rows of org A', n; end if;
  raise notice 'PASS other-org member reads none of org A';
end $$;

-- Anonymous callers cannot write either.
reset role;
set local role anon;
do $$
begin
  begin
    insert into public.payments (org_id, invoice_id, amount, currency)
    values ('10000000-0000-0000-0000-00000000000a',
            '30000000-0000-0000-0000-00000000000a', 5.00, 'INR');
    raise exception 'FAIL anon insert was allowed';
  exception when insufficient_privilege then
    raise notice 'PASS anon insert denied';
  end;
end $$;

reset role;
rollback;
