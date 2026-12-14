-- Tally integration: where synced records came from, the paired connector,
-- sync bookkeeping, the write-back queue, and the one function that applies a
-- sync batch. Spec: docs/tally-integration.md.
--
-- Nothing here talks to Tally. The app's sync job asks the connector (through
-- the gateway Worker) for Tally's XML, turns it into a batch in TypeScript
-- (`src/lib/tally/map.ts`), and hands the batch to `tally_apply_batch`, which
-- does every upsert in one transaction.

-- ---------------------------------------------------------------------------
-- 1. Where a record came from
--
-- `invoices.external_ref` already exists but holds the customer's PO number
-- from CSV imports, so it can't double as Tally's id. `source_ref` is the
-- record's id in its source system: for Tally, the master or voucher GUID
-- (plus `#<bill reference>` when one voucher raises several bills).
-- ---------------------------------------------------------------------------
create type public.record_source as enum ('manual', 'import', 'tally', 'zoho');

alter table public.accounts
  add column source     public.record_source not null default 'manual',
  add column source_ref text,
  add constraint accounts_source_ref_present
    check ((source in ('tally', 'zoho')) = (source_ref is not null));

alter table public.invoices
  add column source     public.record_source not null default 'manual',
  add column source_ref text,
  add constraint invoices_source_ref_present
    check ((source in ('tally', 'zoho')) = (source_ref is not null));

alter table public.payments
  add column source     public.record_source not null default 'manual',
  add column source_ref text,
  add constraint payments_source_ref_present
    check ((source in ('tally', 'zoho')) = (source_ref is not null));

create unique index accounts_org_source_ref_uniq
  on public.accounts (org_id, source, source_ref) where source_ref is not null;
create unique index invoices_org_source_ref_uniq
  on public.invoices (org_id, source, source_ref) where source_ref is not null;
create unique index payments_org_source_ref_uniq
  on public.payments (org_id, source, source_ref) where source_ref is not null;

-- Domain rule change, for review: invoice numbers stay unique per account for
-- everything typed or imported, but not for synced invoices. Tally voucher
-- numbering usually restarts each financial year, so INV-1 for the same
-- customer can legitimately appear in two years; a synced invoice is unique on
-- its GUID instead (the index above). No `on conflict` targets this index, so
-- making it partial changes no write path.
drop index public.invoices_org_account_number_uniq;
create unique index invoices_org_account_number_uniq
  on public.invoices (org_id, account_id, invoice_number_normalized)
  where source_ref is null;

-- ---------------------------------------------------------------------------
-- 2. The paired connector
-- ---------------------------------------------------------------------------
create table public.tally_connections (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs (id) on delete cascade,
  created_by         uuid references auth.users (id) on delete set null,
  -- SHA-256 of the device token, hex. The token itself is shown once, to the
  -- connector, and never stored.
  device_token_hash  text not null unique check (device_token_hash ~ '^[0-9a-f]{64}$'),
  machine_name       text,
  connector_version  text,
  tally_reachable    boolean,
  tally_version      text,
  tally_company_guid text,
  tally_company_name text,
  last_seen_at       timestamptz,
  last_synced_at     timestamptz,
  last_error         text,
  revoked_at         timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- One live connector per organisation: pairing a second one retires the first.
create unique index tally_connections_one_live_per_org
  on public.tally_connections (org_id) where revoked_at is null;

create table public.tally_pairing_codes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  code_hash  text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 3. Sync bookkeeping
-- ---------------------------------------------------------------------------
create table public.tally_sync_cursors (
  connection_id uuid not null references public.tally_connections (id) on delete cascade,
  -- 'ledger' or 'voucher': each has its own alteration counter in Tally.
  object_type   text not null check (object_type in ('ledger', 'voucher')),
  last_alter_id bigint not null default 0 check (last_alter_id >= 0),
  updated_at    timestamptz not null default now(),
  primary key (connection_id, object_type)
);

create table public.tally_sync_runs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  connection_id uuid not null references public.tally_connections (id) on delete cascade,
  kind          text not null check (kind in ('full', 'incremental', 'reconcile')),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  counts        jsonb not null default '{}',
  error         text
);

create index tally_sync_runs_connection_idx on public.tally_sync_runs (connection_id, started_at desc);

-- ---------------------------------------------------------------------------
-- 4. Write-back queue (Phase 2)
-- ---------------------------------------------------------------------------
create type public.tally_write_kind as enum ('receipt', 'credit_note', 'debit_note');
create type public.tally_write_status as enum (
  'awaiting_approval', 'queued', 'sent', 'confirmed', 'failed', 'unknown', 'cancelled'
);

create table public.tally_writes (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs (id) on delete cascade,
  kind               public.tally_write_kind not null,
  invoice_id         uuid not null,
  -- The payment in our app that this receipt mirrors, so the receipt coming
  -- back from Tally links to it instead of counting a second time.
  payment_id         uuid references public.payments (id) on delete set null,
  -- The voucher as we'll post it: ledgers, amount, date, bill reference.
  payload            jsonb not null,
  -- Written into the voucher's narration as `[SS:<marker>]`, so an uncertain
  -- write can be looked up in Tally before anyone retries it.
  marker             uuid not null unique default gen_random_uuid(),
  status             public.tally_write_status not null default 'awaiting_approval',
  created_by         uuid references auth.users (id) on delete set null,
  approved_by        uuid references auth.users (id) on delete set null,
  approved_at        timestamptz,
  tally_voucher_guid text,
  attempts           int not null default 0 check (attempts >= 0),
  last_error         text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint tally_writes_invoice_fk foreign key (invoice_id, org_id)
    references public.invoices (id, org_id) on delete restrict,
  constraint tally_writes_approved_together
    check ((approved_by is null) = (approved_at is null))
);

-- Spec: at most one write per invoice in flight, so an unknown outcome can't
-- be overtaken by a second write against the same bill.
create unique index tally_writes_one_in_flight_per_invoice
  on public.tally_writes (invoice_id) where status in ('queued', 'sent', 'unknown');

-- ---------------------------------------------------------------------------
-- RLS: members read; every change goes through the functions below or the
-- server's service-role sync job.
-- ---------------------------------------------------------------------------
alter table public.tally_connections   enable row level security;
alter table public.tally_pairing_codes enable row level security;
alter table public.tally_sync_cursors  enable row level security;
alter table public.tally_sync_runs     enable row level security;
alter table public.tally_writes        enable row level security;

create policy tally_connections_read_member on public.tally_connections
  for select to authenticated using (app.is_org_member(org_id));
create policy tally_sync_runs_read_member on public.tally_sync_runs
  for select to authenticated using (app.is_org_member(org_id));
create policy tally_writes_read_member on public.tally_writes
  for select to authenticated using (app.is_org_member(org_id));
-- No policies on pairing codes or cursors: nobody reads them but the server.

create trigger tally_connections_touch_updated_at
  before update on public.tally_connections
  for each row execute function app.tg_touch_updated_at();
create trigger tally_writes_touch_updated_at
  before update on public.tally_writes
  for each row execute function app.tg_touch_updated_at();

create trigger tally_connections_audit
  after insert or update or delete on public.tally_connections
  for each row execute function app.tg_audit();
create trigger tally_writes_audit
  after insert or update or delete on public.tally_writes
  for each row execute function app.tg_audit();

-- ---------------------------------------------------------------------------
-- Pairing and disconnecting (owners and admins, from Settings)
-- ---------------------------------------------------------------------------

-- Stores a pairing code the server generated. Only its hash reaches the
-- database; the code itself is shown once, in Settings. Any unused code the
-- org had is withdrawn, so only the latest one works.
create or replace function public.tally_create_pairing_code(
  p_org        uuid,
  p_code_hash  text,
  p_expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  if p_expires_at <= now() or p_expires_at > now() + interval '1 hour' then
    raise exception 'invalid_expiry';
  end if;

  delete from public.tally_pairing_codes c where c.org_id = p_org and c.used_at is null;

  insert into public.tally_pairing_codes (org_id, created_by, code_hash, expires_at)
  values (p_org, auth.uid(), p_code_hash, p_expires_at)
  returning id into v_id;
  return v_id;
end;
$$;

-- Disconnects the org's connector: its token stops working at once.
create or replace function public.tally_disconnect(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  update public.tally_connections c
     set revoked_at = now()
   where c.org_id = p_org and c.revoked_at is null;
end;
$$;

-- Asks for a payment recorded here to be posted to Tally as a receipt. Any
-- member can ask; an owner or admin approves (`tally_approve_write`). Only for
-- invoices that came from Tally, since the receipt has to name the customer's
-- Tally ledger and the bill. The payload is built here from our own records,
-- so nothing the browser sends ends up in Tally except the deposit ledger.
create or replace function public.tally_queue_receipt(p_payment uuid, p_deposit_ledger text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_invoice public.invoices;
  v_account public.accounts;
  v_id      uuid;
begin
  select * into v_payment from public.payments p where p.id = p_payment;
  if v_payment.id is null or not app.is_org_member(v_payment.org_id) then
    raise exception 'forbidden';
  end if;
  if v_payment.source = 'tally' then
    raise exception 'payment_already_in_tally';
  end if;
  if nullif(btrim(p_deposit_ledger), '') is null or length(p_deposit_ledger) > 200 then
    raise exception 'deposit_ledger_required';
  end if;
  if not exists (
    select 1 from public.tally_connections c
     where c.org_id = v_payment.org_id and c.revoked_at is null
  ) then
    raise exception 'tally_not_connected';
  end if;

  select * into v_invoice from public.invoices i where i.id = v_payment.invoice_id;
  select * into v_account from public.accounts a where a.id = v_invoice.account_id;
  if v_invoice.source <> 'tally' or v_account.source <> 'tally' then
    raise exception 'invoice_not_from_tally';
  end if;
  if v_payment.currency <> 'INR' then
    raise exception 'currency_not_supported';
  end if;
  if exists (
    select 1 from public.tally_writes w
     where w.payment_id = v_payment.id and w.status not in ('failed', 'cancelled')
  ) then
    raise exception 'write_exists';
  end if;

  insert into public.tally_writes (org_id, kind, invoice_id, payment_id, payload, created_by)
  values (
    v_payment.org_id, 'receipt', v_invoice.id, v_payment.id,
    jsonb_build_object(
      'date', v_payment.paid_on,
      'party_ledger', v_account.name,
      'deposit_ledger', btrim(p_deposit_ledger),
      -- The bill's name in Tally: after the `#` in `<voucher guid>#<bill>`.
      'bill_reference', coalesce(nullif(split_part(v_invoice.source_ref, '#', 2), ''), v_invoice.invoice_number),
      'amount', to_char(v_payment.amount, 'FM999999999999990.00'),
      'narration', left(concat_ws(' ', 'Settle Swiftly', nullif(v_payment.reference, '')), 200)
    ),
    auth.uid()
  )
  returning id into v_id;
  return v_id;
end;
$$;
grant execute on function public.tally_queue_receipt(uuid, text) to authenticated;
revoke execute on function public.tally_queue_receipt(uuid, text) from public, anon;

-- Approves a write-back, which queues it for the next sync.
create or replace function public.tally_approve_write(p_write uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_write public.tally_writes;
begin
  select * into v_write from public.tally_writes w where w.id = p_write for update;
  if v_write.id is null
     or not app.has_org_role(v_write.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  if v_write.status <> 'awaiting_approval' then
    raise exception 'write_not_awaiting_approval';
  end if;
  update public.tally_writes w
     set status = 'queued', approved_by = auth.uid(), approved_at = now()
   where w.id = p_write;
end;
$$;

grant execute on function public.tally_create_pairing_code(uuid, text, timestamptz) to authenticated;
grant execute on function public.tally_disconnect(uuid) to authenticated;
grant execute on function public.tally_approve_write(uuid) to authenticated;
revoke execute on function public.tally_create_pairing_code(uuid, text, timestamptz) from public, anon;
revoke execute on function public.tally_disconnect(uuid) from public, anon;
revoke execute on function public.tally_approve_write(uuid) from public, anon;

-- ---------------------------------------------------------------------------
-- Server-only: the connector has no user session, so these run with the
-- service role from the app's connector endpoints and sync job.
-- ---------------------------------------------------------------------------

-- Swaps a pairing code for a connection. Retires the org's previous
-- connection, if any, in the same transaction.
create or replace function public.tally_redeem_pairing_code(
  p_code_hash         text,
  p_token_hash        text,
  p_machine_name      text,
  p_connector_version text
)
returns table (connection_id uuid, org_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code public.tally_pairing_codes;
  v_id   uuid;
begin
  select * into v_code
    from public.tally_pairing_codes c
   where c.code_hash = p_code_hash
   for update;

  if v_code.id is null or v_code.used_at is not null or v_code.expires_at <= now() then
    raise exception 'pairing_code_invalid';
  end if;

  update public.tally_pairing_codes c set used_at = now() where c.id = v_code.id;
  update public.tally_connections c
     set revoked_at = now()
   where c.org_id = v_code.org_id and c.revoked_at is null;

  insert into public.tally_connections (
    org_id, created_by, device_token_hash, machine_name, connector_version, last_seen_at
  )
  values (
    v_code.org_id, v_code.created_by, p_token_hash,
    left(nullif(btrim(p_machine_name), ''), 120), left(nullif(btrim(p_connector_version), ''), 40),
    now()
  )
  returning id into v_id;

  return query select v_id, v_code.org_id;
end;
$$;

-- Resolves a device token to its live connection. Null when revoked or unknown.
create or replace function public.tally_connection_for_token(p_token_hash text)
returns table (connection_id uuid, org_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.org_id
    from public.tally_connections c
   where c.device_token_hash = p_token_hash and c.revoked_at is null;
$$;

-- Records what the connector last said about itself and Tally.
create or replace function public.tally_touch_connection(p_connection uuid, p_status jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tally_connections c
     set last_seen_at       = now(),
         connector_version  = coalesce(left(p_status ->> 'connector_version', 40), c.connector_version),
         machine_name       = coalesce(left(p_status ->> 'machine_name', 120), c.machine_name),
         tally_reachable    = coalesce((p_status ->> 'tally_reachable')::boolean, c.tally_reachable),
         tally_version      = coalesce(left(p_status ->> 'tally_version', 40), c.tally_version),
         tally_company_guid = coalesce(p_status ->> 'tally_company_guid', c.tally_company_guid),
         tally_company_name = coalesce(left(p_status ->> 'tally_company_name', 200), c.tally_company_name),
         last_error         = case when p_status ? 'last_error' then p_status ->> 'last_error'
                                   else c.last_error end
   where c.id = p_connection and c.revoked_at is null;
$$;

-- ---------------------------------------------------------------------------
-- Applying a sync batch
--
-- One call per batch, one transaction: a batch either lands whole or not at
-- all, and the cursors only move when it lands. Batch shape is
-- `tallyBatchSchema` in src/lib/tally/batch.ts; the TypeScript side has
-- already parsed Tally's XML and dropped anything it couldn't read.
--
-- Matching, in order:
--   accounts  — by Tally GUID; else an unlinked account with the same
--               normalised name is linked (manual or CSV entry made before
--               connecting); else created.
--   invoices  — by GUID; else an unlinked invoice with the same account and
--               number is linked, its amount and dates taken from Tally (Tally
--               is the source of truth for money); else created.
--   payments  — by GUID; else, when the voucher carries our write marker, the
--               payment that write mirrored is linked; else created against
--               the invoice with that account and bill reference.
-- ---------------------------------------------------------------------------
create or replace function public.tally_apply_batch(p_connection uuid, p_batch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org       uuid;
  v_counts    jsonb := jsonb_build_object(
    'accounts_created', 0, 'accounts_linked', 0, 'accounts_updated', 0,
    'contacts_created', 0,
    'invoices_created', 0, 'invoices_linked', 0, 'invoices_updated', 0,
    'payments_created', 0, 'payments_linked', 0, 'payments_updated', 0,
    'invoices_voided', 0
  );
  v_skipped   jsonb := '[]'::jsonb;
  v_item      jsonb;
  v_account   public.accounts;
  v_invoice   public.invoices;
  v_payment   public.payments;
  v_write     public.tally_writes;
  v_account_id uuid;
  v_invoice_id uuid;
  v_term      int;
  v_issue     date;
  v_due       date;
  v_amount    numeric(15, 2);
  v_ref       text;
begin
  select c.org_id into v_org
    from public.tally_connections c
   where c.id = p_connection and c.revoked_at is null;
  if v_org is null then
    raise exception 'connection_revoked';
  end if;

  -- Accounts ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'accounts', '[]'::jsonb)) loop
    v_ref  := v_item ->> 'source_ref';
    v_term := nullif(v_item ->> 'term_days', '')::int;
    if v_term is not null and v_term <= 0 then v_term := null; end if;

    select * into v_account from public.accounts a
     where a.org_id = v_org and a.source = 'tally' and a.source_ref = v_ref;

    if v_account.id is null then
      select * into v_account from public.accounts a
       where a.org_id = v_org
         and a.name_normalized = app.normalize_account_name(v_item ->> 'name');
      if v_account.id is not null and v_account.source_ref is not null then
        v_skipped := v_skipped || jsonb_build_object(
          'kind', 'account', 'ref', v_item ->> 'name',
          'reason', 'Another Tally ledger already uses this name.');
        continue;
      end if;

      if v_account.id is not null then
        -- Take the ledger's spelling: vouchers name their party exactly as the
        -- ledger does, and the normalised names already match.
        update public.accounts a
           set source = 'tally', source_ref = v_ref, last_synced_at = now(),
               name = v_item ->> 'name',
               term_days = coalesce(v_term, a.term_days),
               terms_preset = case coalesce(v_term, a.term_days)
                                when 30 then 'net_30' when 45 then 'net_45' else 'custom' end
         where a.id = v_account.id
        returning * into v_account;
        v_counts := jsonb_set(v_counts, '{accounts_linked}', to_jsonb((v_counts ->> 'accounts_linked')::int + 1));
      else
        insert into public.accounts (org_id, name, term_days, terms_preset, source, source_ref, last_synced_at)
        values (
          v_org, v_item ->> 'name', coalesce(v_term, 30),
          case coalesce(v_term, 30) when 30 then 'net_30' when 45 then 'net_45' else 'custom' end,
          'tally', v_ref, now()
        )
        returning * into v_account;
        v_counts := jsonb_set(v_counts, '{accounts_created}', to_jsonb((v_counts ->> 'accounts_created')::int + 1));
      end if;
    else
      begin
        update public.accounts a
           set name = v_item ->> 'name', last_synced_at = now(),
               term_days = coalesce(v_term, a.term_days),
               terms_preset = case coalesce(v_term, a.term_days)
                                when 30 then 'net_30' when 45 then 'net_45' else 'custom' end
         where a.id = v_account.id
           and (a.name is distinct from v_item ->> 'name'
                or (v_term is not null and a.term_days is distinct from v_term));
        -- No `returning into` here: with nothing to change it would blank
        -- v_account, which the contact step below still needs.
        if found then
          v_counts := jsonb_set(v_counts, '{accounts_updated}', to_jsonb((v_counts ->> 'accounts_updated')::int + 1));
        end if;
      exception when unique_violation then
        v_skipped := v_skipped || jsonb_build_object(
          'kind', 'account', 'ref', v_item ->> 'name',
          'reason', 'Renamed in Tally to a name another account already uses.');
      end;
    end if;

    -- A first contact from the ledger's mailing details, only for an account
    -- with none: contacts are ours to manage once they exist.
    if (nullif(btrim(v_item ->> 'email'), '') is not null or nullif(btrim(v_item ->> 'phone'), '') is not null)
       and not exists (select 1 from public.contacts c where c.account_id = v_account.id) then
      -- Email is on only when there is an address (contacts_channel_reachable);
      -- WhatsApp and SMS stay off until someone confirms the number.
      insert into public.contacts (org_id, account_id, name, email, phone, priority, channel_email)
      values (
        v_org, v_account.id, 'Accounts',
        lower(nullif(btrim(v_item ->> 'email'), '')), nullif(btrim(v_item ->> 'phone'), ''), 'P0',
        nullif(btrim(v_item ->> 'email'), '') is not null
      );
      v_counts := jsonb_set(v_counts, '{contacts_created}', to_jsonb((v_counts ->> 'contacts_created')::int + 1));
    end if;
  end loop;

  -- Invoices ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'invoices', '[]'::jsonb)) loop
    v_ref        := v_item ->> 'source_ref';
    v_account_id := app.tally_account_for_party(v_org, v_item ->> 'party_name');
    v_amount     := (v_item ->> 'amount')::numeric(15, 2);
    v_issue      := (v_item ->> 'issue_date')::date;
    v_due        := greatest((v_item ->> 'due_date')::date, v_issue);

    if v_account_id is null then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'invoice', 'ref', v_item ->> 'invoice_number',
        'reason', format('No account for party "%s".', v_item ->> 'party_name'));
      continue;
    end if;

    select * into v_invoice from public.invoices i
     where i.org_id = v_org and i.source = 'tally' and i.source_ref = v_ref;

    if v_invoice.id is not null then
      update public.invoices i
         set account_id = v_account_id, invoice_number = v_item ->> 'invoice_number',
             amount = v_amount, issue_date = v_issue, due_date = v_due
       where i.id = v_invoice.id
         and (i.account_id, i.invoice_number, i.amount, i.issue_date, i.due_date)
             is distinct from (v_account_id, v_item ->> 'invoice_number', v_amount, v_issue, v_due);
      if found then
        v_counts := jsonb_set(v_counts, '{invoices_updated}', to_jsonb((v_counts ->> 'invoices_updated')::int + 1));
      end if;
      continue;
    end if;

    select * into v_invoice from public.invoices i
     where i.org_id = v_org and i.account_id = v_account_id and i.source_ref is null
       and i.invoice_number_normalized = app.normalize_invoice_number(v_item ->> 'invoice_number');

    if v_invoice.id is not null then
      update public.invoices i
         set source = 'tally', source_ref = v_ref,
             amount = v_amount, issue_date = v_issue, due_date = v_due
       where i.id = v_invoice.id;
      select * into v_account from public.accounts a where a.id = v_account_id;
      perform app.log_activity(
        v_account, 'invoice_edited',
        format('%s linked to Tally', v_invoice.invoice_number),
        case when v_invoice.amount <> v_amount
             then format('Amount taken from Tally: %s (was %s).', v_amount, v_invoice.amount)
             else '' end
      );
      v_counts := jsonb_set(v_counts, '{invoices_linked}', to_jsonb((v_counts ->> 'invoices_linked')::int + 1));
    else
      insert into public.invoices (
        org_id, account_id, invoice_number, amount, currency, issue_date, due_date, source, source_ref
      )
      values (
        v_org, v_account_id, v_item ->> 'invoice_number', v_amount, 'INR', v_issue, v_due, 'tally', v_ref
      );
      v_counts := jsonb_set(v_counts, '{invoices_created}', to_jsonb((v_counts ->> 'invoices_created')::int + 1));
    end if;
  end loop;

  -- Payments (receipts and credit notes) ----------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'payments', '[]'::jsonb)) loop
    v_ref    := v_item ->> 'source_ref';
    v_amount := (v_item ->> 'amount')::numeric(15, 2);

    select * into v_payment from public.payments p
     where p.org_id = v_org and p.source = 'tally' and p.source_ref = v_ref;
    if v_payment.id is not null then
      update public.payments p
         set amount = v_amount, paid_on = (v_item ->> 'paid_on')::date,
             reference = nullif(v_item ->> 'reference', '')
       where p.id = v_payment.id
         and (p.amount, p.paid_on, p.reference)
             is distinct from (v_amount, (v_item ->> 'paid_on')::date, nullif(v_item ->> 'reference', ''));
      if found then
        v_counts := jsonb_set(v_counts, '{payments_updated}', to_jsonb((v_counts ->> 'payments_updated')::int + 1));
      end if;
      continue;
    end if;

    -- Our own write coming back: link the payment it mirrored.
    if v_item ? 'write_marker' then
      select * into v_write from public.tally_writes w
       where w.org_id = v_org and w.marker = (v_item ->> 'write_marker')::uuid;
      if v_write.id is not null then
        update public.tally_writes w
           set status = 'confirmed', tally_voucher_guid = split_part(v_ref, '#', 1), last_error = null
         where w.id = v_write.id and w.status <> 'confirmed';
        if v_write.payment_id is not null then
          update public.payments p
             set source = 'tally', source_ref = v_ref
           where p.id = v_write.payment_id and p.source_ref is null;
          if found then
            v_counts := jsonb_set(v_counts, '{payments_linked}', to_jsonb((v_counts ->> 'payments_linked')::int + 1));
            continue;
          end if;
        end if;
      end if;
    end if;

    v_account_id := app.tally_account_for_party(v_org, v_item ->> 'party_name');
    select i.id into v_invoice_id from public.invoices i
     where i.org_id = v_org and i.account_id = v_account_id and i.status <> 'void'
       and i.currency = 'INR'
       and i.invoice_number_normalized = app.normalize_invoice_number(v_item ->> 'invoice_number')
     order by (i.source = 'tally') desc, i.issue_date desc
     limit 1;

    if v_invoice_id is null then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'payment', 'ref', v_item ->> 'invoice_number',
        'reason', 'No matching invoice for this receipt.');
      continue;
    end if;

    insert into public.payments (
      org_id, invoice_id, amount, currency, paid_on, method, reference, source, source_ref
    )
    values (
      v_org, v_invoice_id, v_amount, 'INR', (v_item ->> 'paid_on')::date,
      nullif(v_item ->> 'method', ''), nullif(v_item ->> 'reference', ''), 'tally', v_ref
    );
    v_counts := jsonb_set(v_counts, '{payments_created}', to_jsonb((v_counts ->> 'payments_created')::int + 1));
  end loop;

  -- Deleted or cancelled in Tally ------------------------------------------
  -- A loop, not `returning into`: one voucher can carry several bills.
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'voided', '[]'::jsonb)) loop
    for v_invoice in
      update public.invoices i
         set status = 'void'
       where i.org_id = v_org and i.source = 'tally'
         -- Voided entries are voucher GUIDs; an invoice's ref is `<GUID>#<bill>`.
         and split_part(i.source_ref, '#', 1) = v_item #>> '{}'
         and i.status <> 'void'
      returning *
    loop
      select * into v_account from public.accounts a where a.id = v_invoice.account_id;
      perform app.log_activity(
        v_account, 'invoice_edited',
        format('%s removed in Tally', v_invoice.invoice_number),
        'Deleted or cancelled in Tally, so it is no longer chased.', 'warn'
      );
      v_counts := jsonb_set(v_counts, '{invoices_voided}', to_jsonb((v_counts ->> 'invoices_voided')::int + 1));
    end loop;
  end loop;

  -- Cursors move only with the batch they came from.
  insert into public.tally_sync_cursors (connection_id, object_type, last_alter_id)
  select p_connection, kv.key, (kv.value #>> '{}')::bigint
    from jsonb_each(coalesce(p_batch -> 'cursors', '{}'::jsonb)) kv
   where kv.key in ('ledger', 'voucher')
  on conflict (connection_id, object_type) do update
    set last_alter_id = greatest(public.tally_sync_cursors.last_alter_id, excluded.last_alter_id),
        updated_at = now();

  update public.tally_connections c
     set last_synced_at = now(), last_error = null
   where c.id = p_connection;

  return v_counts || jsonb_build_object('skipped', v_skipped);
end;
$$;

-- The account a Tally party name refers to: the synced ledger of that exact
-- name first, then any account with the same normalised name.
create or replace function app.tally_account_for_party(p_org uuid, p_party text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.id
    from public.accounts a
   where a.org_id = p_org
     and (a.name = p_party or a.name_normalized = app.normalize_account_name(p_party))
   order by (a.source = 'tally' and a.name = p_party) desc
   limit 1;
$$;

-- Records a write's outcome from the connector's reply.
create or replace function public.tally_set_write_status(
  p_write        uuid,
  p_status       public.tally_write_status,
  p_voucher_guid text default null,
  p_error        text default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tally_writes w
     set status             = p_status,
         tally_voucher_guid = coalesce(p_voucher_guid, w.tally_voucher_guid),
         last_error         = p_error,
         attempts           = w.attempts + case when p_status = 'sent' then 1 else 0 end
   where w.id = p_write;
$$;

revoke execute on function public.tally_redeem_pairing_code(text, text, text, text) from public, anon, authenticated;
revoke execute on function public.tally_connection_for_token(text) from public, anon, authenticated;
revoke execute on function public.tally_touch_connection(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.tally_apply_batch(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.tally_set_write_status(uuid, public.tally_write_status, text, text) from public, anon, authenticated;
revoke execute on function app.tally_account_for_party(uuid, text) from public, anon, authenticated;
grant execute on function public.tally_redeem_pairing_code(text, text, text, text) to service_role;
grant execute on function public.tally_connection_for_token(text) to service_role;
grant execute on function public.tally_touch_connection(uuid, jsonb) to service_role;
grant execute on function public.tally_apply_batch(uuid, jsonb) to service_role;
grant execute on function public.tally_set_write_status(uuid, public.tally_write_status, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- The sync job. Read-only towards Tally and idempotent here, so it ships
-- enabled: with no connected organisation it returns at once.
-- ---------------------------------------------------------------------------
select cron.schedule(
  'tally-sync',
  '*/15 * * * *',
  $$select app.cron_post('/api/v1/internal/tally/sync', 240000)$$
);
