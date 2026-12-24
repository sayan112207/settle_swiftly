-- Zoho Books integration: OAuth connections, sync state, write-back queue, and
-- the function that applies a sync batch.
--
-- Builds on 20261204120000_tally_integration.sql, which added `record_source`
-- (with 'zoho') and `source` / `source_ref` on accounts, invoices and payments.
--
-- Zoho Books is a cloud API, so unlike Tally there is no connector: the app
-- holds an OAuth refresh token per org and calls Zoho directly. Tokens are
-- encrypted by the app (AES-256-GCM, key in ZOHO_TOKEN_KEY) before they reach
-- this database, so a database dump alone can't be used against Zoho.
--
-- How Zoho records map:
--   contact (customer)  → account,  source_ref = contact_id
--   invoice             → invoice,  source_ref = invoice_id
--   what's been settled → one payment per invoice, source_ref = '<invoice_id>#settled'
--   our payment posted  → that payment, source_ref = 'payment:<payment_id>'
--
-- "Settled" is the invoice's total minus its balance in Zoho: receipts, credit
-- notes and write-offs together. Reading it off the invoice costs one API call
-- per 200 invoices, where reading each payment's allocations would cost one
-- call per payment, against a daily limit of 1,000–10,000 calls. The row is
-- kept equal to settled minus any payments we posted ourselves, so nothing is
-- counted twice. See docs/zoho-integration.md.

-- ---------------------------------------------------------------------------
-- Connections
-- ---------------------------------------------------------------------------
create table public.zoho_connections (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  connected_by          uuid references auth.users (id) on delete set null,
  -- Zoho's data-centre code from the OAuth redirect: us, eu, in, au, jp, ca, sa, cn.
  data_center           text not null check (data_center in ('us', 'eu', 'in', 'au', 'jp', 'ca', 'sa', 'cn')),
  -- Encrypted by the app: 'v1.<iv>.<ciphertext>', base64url. Never plaintext.
  refresh_token_enc     text not null check (refresh_token_enc like 'v1.%'),
  access_token_enc      text check (access_token_enc like 'v1.%'),
  access_expires_at     timestamptz,
  scopes                text not null,
  -- Chosen after consent: one Zoho login can see several Books organisations.
  zoho_org_id           text check (zoho_org_id ~ '^[0-9]{1,30}$'),
  zoho_org_name         text,
  base_currency         char(3),
  -- Write-back defaults: the Zoho bank/cash account receipts are deposited to.
  deposit_account_id    text check (deposit_account_id ~ '^[0-9]{1,30}$'),
  sync_locked_until     timestamptz,
  api_calls_today       integer not null default 0,
  api_calls_day         date,
  last_synced_at        timestamptz,
  last_error            text,
  revoked_at            timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- One live connection per org; reconnecting revokes the old one.
create unique index zoho_connections_one_live_per_org
  on public.zoho_connections (org_id) where revoked_at is null;

-- The OAuth `state` for a connect in progress: hashed, single use, 10 minutes.
create table public.zoho_oauth_states (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  created_by  uuid references auth.users (id) on delete set null,
  state_hash  text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Per object: where incremental sync resumes, and how far the first sync got.
create table public.zoho_sync_cursors (
  connection_id  uuid not null references public.zoho_connections (id) on delete cascade,
  object_type    text not null check (object_type in ('contacts', 'invoices')),
  -- Zoho's last_modified_time of the newest record applied. Only moves forward.
  modified_since timestamptz,
  -- First-sync progress: {"phase": "...", "page": n}; null once done.
  backfill       jsonb,
  updated_at     timestamptz not null default now(),
  primary key (connection_id, object_type)
);

create table public.zoho_sync_runs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  connection_id uuid not null references public.zoho_connections (id) on delete cascade,
  kind          text not null check (kind in ('backfill', 'incremental', 'reconcile')),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  api_calls     integer not null default 0,
  counts        jsonb not null default '{}',
  error         text
);
create index zoho_sync_runs_connection_idx on public.zoho_sync_runs (connection_id, started_at desc);

-- ---------------------------------------------------------------------------
-- Write-back queue: payments recorded here, posted to Zoho as customer payments
-- ---------------------------------------------------------------------------
create type public.zoho_write_status as enum (
  'awaiting_approval', 'queued', 'confirmed', 'failed', 'unknown', 'cancelled'
);

create table public.zoho_writes (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  invoice_id       uuid not null references public.invoices (id) on delete cascade,
  payment_id       uuid not null references public.payments (id) on delete cascade,
  payload          jsonb not null,
  -- Sent as the payment's reference_number, so an uncertain write can be found
  -- in Zoho before it is tried again.
  reference        text not null unique check (reference ~ '^SS-[0-9A-F]{12}$'),
  status           public.zoho_write_status not null default 'awaiting_approval',
  created_by       uuid references auth.users (id) on delete set null,
  approved_by      uuid references auth.users (id) on delete set null,
  approved_at      timestamptz,
  zoho_payment_id  text,
  attempts         integer not null default 0,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index zoho_writes_org_status_idx on public.zoho_writes (org_id, status);
-- A payment goes to Zoho once.
create unique index zoho_writes_one_per_payment
  on public.zoho_writes (payment_id) where status not in ('failed', 'cancelled');

-- ---------------------------------------------------------------------------
-- RLS: members read connection status, runs and writes. Tokens are encrypted,
-- but members still never get the token columns: a view exposes the rest.
-- ---------------------------------------------------------------------------
alter table public.zoho_connections  enable row level security;
alter table public.zoho_oauth_states enable row level security;
alter table public.zoho_sync_cursors enable row level security;
alter table public.zoho_sync_runs    enable row level security;
alter table public.zoho_writes       enable row level security;

create policy zoho_sync_runs_read_member on public.zoho_sync_runs
  for select to authenticated using (app.is_org_member(org_id));
create policy zoho_writes_read_member on public.zoho_writes
  for select to authenticated using (app.is_org_member(org_id));

-- Members may read a connection's status, but never its token columns: RLS
-- picks the rows, column privileges keep the tokens out of every select.
create policy zoho_connections_read_member on public.zoho_connections
  for select to authenticated using (app.is_org_member(org_id));
revoke all on public.zoho_connections from anon, authenticated;
grant select (id, org_id, data_center, zoho_org_id, zoho_org_name, base_currency,
              deposit_account_id, api_calls_today, api_calls_day, last_synced_at,
              last_error, revoked_at, created_at)
  on public.zoho_connections to authenticated;
revoke all on public.zoho_oauth_states, public.zoho_sync_cursors from anon, authenticated;

create trigger zoho_connections_touch_updated_at
  before update on public.zoho_connections
  for each row execute function app.tg_touch_updated_at();
create trigger zoho_writes_touch_updated_at
  before update on public.zoho_writes
  for each row execute function app.tg_touch_updated_at();
-- The audit trigger now takes column names to leave out of its snapshots, so
-- token ciphertext never gets copied into audit_log. With no arguments it
-- records whole rows, as before.
create or replace function app.tg_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor   uuid;
  v_setting text;
  v_org     uuid;
  v_row     jsonb;
  v_rec     text;
  v_drop    text[] := coalesce(tg_argv, '{}'::text[]);
begin
  v_setting := nullif(current_setting('app.actor_id', true), '');
  if v_setting is not null
     and v_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then
    v_actor := v_setting::uuid;
  end if;
  v_actor := coalesce(auth.uid(), v_actor);

  v_row := case tg_op when 'DELETE' then to_jsonb(old) else to_jsonb(new) end;

  v_org := nullif(
    coalesce(
      v_row ->> 'org_id',
      case when tg_table_name = 'orgs' then v_row ->> 'id' end
    ),
    ''
  )::uuid;

  -- Tables with a composite primary key have no single `id` to record.
  v_rec := coalesce(
    v_row ->> 'id',
    case
      when tg_table_name = 'org_members'
        then (v_row ->> 'org_id') || ':' || (v_row ->> 'user_id')
      when tg_table_name = 'reminder_recipients'
        then (v_row ->> 'reminder_id') || ':' || (v_row ->> 'contact_id')
    end
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, op, before, after)
  values (
    v_org, v_actor, tg_table_schema || '.' || tg_table_name, v_rec, tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - v_drop end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - v_drop end
  );

  return case tg_op when 'DELETE' then old else new end;
end;
$$;

create trigger zoho_connections_audit
  after insert or update or delete on public.zoho_connections
  for each row execute function app.tg_audit('refresh_token_enc', 'access_token_enc');
create trigger zoho_writes_audit
  after insert or update or delete on public.zoho_writes
  for each row execute function app.tg_audit();

-- ---------------------------------------------------------------------------
-- Settings (owners and admins), called with the user's session
-- ---------------------------------------------------------------------------

-- Starts a connect: stores the hashed OAuth state.
create or replace function public.zoho_begin_connect(p_org uuid, p_state_hash text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  if p_expires_at > now() + interval '15 minutes' then
    raise exception 'expiry_too_long';
  end if;
  delete from public.zoho_oauth_states s where s.org_id = p_org and s.expires_at < now();
  insert into public.zoho_oauth_states (org_id, created_by, state_hash, expires_at)
  values (p_org, auth.uid(), p_state_hash, p_expires_at);
end;
$$;
grant execute on function public.zoho_begin_connect(uuid, text, timestamptz) to authenticated;
revoke execute on function public.zoho_begin_connect(uuid, text, timestamptz) from public, anon;

-- Disconnects. The app revokes the token at Zoho first, best effort.
create or replace function public.zoho_disconnect(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  update public.zoho_connections c
     set revoked_at = now(), refresh_token_enc = 'v1.revoked', access_token_enc = null
   where c.org_id = p_org and c.revoked_at is null;
  update public.zoho_writes w
     set status = 'cancelled', last_error = 'Zoho Books was disconnected.'
   where w.org_id = p_org and w.status in ('awaiting_approval', 'queued');
  -- A consent started before the disconnect can't bring the connection back.
  update public.zoho_oauth_states s
     set used_at = now()
   where s.org_id = p_org and s.used_at is null;
end;
$$;
grant execute on function public.zoho_disconnect(uuid) to authenticated;
revoke execute on function public.zoho_disconnect(uuid) from public, anon;

-- Sets the Zoho bank or cash account receipts are deposited to.
create or replace function public.zoho_set_deposit_account(p_org uuid, p_account_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  update public.zoho_connections c
     set deposit_account_id = nullif(btrim(p_account_id), '')
   where c.org_id = p_org and c.revoked_at is null;
  if not found then
    raise exception 'zoho_not_connected';
  end if;
end;
$$;
grant execute on function public.zoho_set_deposit_account(uuid, text) to authenticated;
revoke execute on function public.zoho_set_deposit_account(uuid, text) from public, anon;

-- Asks for a payment recorded here to be posted to Zoho. Any member can ask;
-- an owner or admin approves. The payload is built from our own records: the
-- browser chooses only the payment mode.
create or replace function public.zoho_queue_payment(p_payment uuid, p_payment_mode text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_invoice public.invoices;
  v_account public.accounts;
  v_conn    public.zoho_connections;
  v_id      uuid := gen_random_uuid();
begin
  select * into v_payment from public.payments p where p.id = p_payment;
  if v_payment.id is null or not app.is_org_member(v_payment.org_id) then
    raise exception 'forbidden';
  end if;
  if v_payment.source = 'zoho' then
    raise exception 'payment_already_in_zoho';
  end if;
  if p_payment_mode is null or p_payment_mode not in ('cash', 'check', 'banktransfer', 'bankremittance', 'creditcard', 'autotransaction', 'others') then
    raise exception 'payment_mode_invalid';
  end if;
  select * into v_conn from public.zoho_connections c
   where c.org_id = v_payment.org_id and c.revoked_at is null;
  if v_conn.id is null or v_conn.zoho_org_id is null then
    raise exception 'zoho_not_connected';
  end if;

  select * into v_invoice from public.invoices i where i.id = v_payment.invoice_id;
  select * into v_account from public.accounts a where a.id = v_invoice.account_id;
  if v_invoice.source <> 'zoho' or v_account.source <> 'zoho' then
    raise exception 'invoice_not_from_zoho';
  end if;
  if v_invoice.status = 'void' then
    raise exception 'invoice_void';
  end if;
  -- A payment in another currency needs an exchange rate we don't hold.
  if v_conn.base_currency is distinct from v_payment.currency then
    raise exception 'currency_not_supported';
  end if;
  if exists (
    select 1 from public.zoho_writes w
     where w.payment_id = v_payment.id and w.status not in ('failed', 'cancelled')
  ) then
    raise exception 'write_exists';
  end if;

  insert into public.zoho_writes (id, org_id, invoice_id, payment_id, payload, reference, created_by)
  values (
    v_id, v_payment.org_id, v_invoice.id, v_payment.id,
    jsonb_build_object(
      'customer_id', v_account.source_ref,
      'invoice_id', v_invoice.source_ref,
      'amount', to_char(v_payment.amount, 'FM999999999999990.00'),
      'date', v_payment.paid_on,
      'payment_mode', p_payment_mode,
      'description', left(concat_ws(' ', 'Recorded in Settle Swiftly.', nullif(v_payment.reference, '')), 500)
    ),
    'SS-' || upper(left(replace(v_id::text, '-', ''), 12)),
    auth.uid()
  );
  return v_id;
end;
$$;
grant execute on function public.zoho_queue_payment(uuid, text) to authenticated;
revoke execute on function public.zoho_queue_payment(uuid, text) from public, anon;

create or replace function public.zoho_approve_write(p_write uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_write public.zoho_writes;
begin
  select * into v_write from public.zoho_writes w where w.id = p_write;
  if v_write.id is null
     or not app.has_org_role(v_write.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  if v_write.status <> 'awaiting_approval' then
    raise exception 'write_not_awaiting_approval';
  end if;
  -- Disconnect may have cancelled it since the read above: approve only a
  -- write that is still waiting, or report the conflict.
  update public.zoho_writes w
     set status = 'queued', approved_by = auth.uid(), approved_at = now()
   where w.id = p_write and w.status = 'awaiting_approval';
  if not found then
    raise exception 'write_not_awaiting_approval';
  end if;
end;
$$;
grant execute on function public.zoho_approve_write(uuid) to authenticated;
revoke execute on function public.zoho_approve_write(uuid) from public, anon;

-- ---------------------------------------------------------------------------
-- System (service role only)
-- ---------------------------------------------------------------------------

-- Finishes a connect: uses the state once and stores the encrypted tokens.
-- Any earlier live connection for the org is revoked.
create or replace function public.zoho_finish_connect(
  p_state_hash  text,
  p_data_center text,
  p_refresh_enc text,
  p_access_enc  text,
  p_access_expires_at timestamptz,
  p_scopes      text
)
returns table (connection_id uuid, org_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.zoho_oauth_states;
  v_id    uuid;
begin
  update public.zoho_oauth_states s
     set used_at = now()
   where s.state_hash = p_state_hash and s.used_at is null and s.expires_at > now()
  returning * into v_state;
  if v_state.id is null then
    raise exception 'state_invalid';
  end if;
  -- The person who started the connect may have lost admin since.
  if not exists (
    select 1 from public.org_members m
     where m.org_id = v_state.org_id and m.user_id = v_state.created_by
       and m.role in ('owner', 'admin')
  ) then
    raise exception 'forbidden';
  end if;

  update public.zoho_connections c
     set revoked_at = now(), refresh_token_enc = 'v1.revoked', access_token_enc = null
   where c.org_id = v_state.org_id and c.revoked_at is null;

  insert into public.zoho_connections (
    org_id, connected_by, data_center, refresh_token_enc, access_token_enc, access_expires_at, scopes
  )
  values (
    v_state.org_id, v_state.created_by, p_data_center, p_refresh_enc, p_access_enc, p_access_expires_at, p_scopes
  )
  returning id into v_id;

  return query select v_id, v_state.org_id;
end;
$$;

-- Picks the Books organisation to sync. Only before the first sync: switching
-- organisations later would mix two companies' books, so that is a reconnect.
create or replace function public.zoho_set_organization(
  p_connection uuid, p_zoho_org_id text, p_name text, p_currency text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.zoho_connections c
     set zoho_org_id = p_zoho_org_id, zoho_org_name = p_name, base_currency = upper(p_currency)
   where c.id = p_connection and c.revoked_at is null
     and (c.zoho_org_id is null or c.zoho_org_id = p_zoho_org_id);
  if not found then
    raise exception 'organization_locked';
  end if;
end;
$$;

-- Stores a refreshed access token (encrypted).
create or replace function public.zoho_store_access_token(
  p_connection uuid, p_access_enc text, p_expires_at timestamptz
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.zoho_connections c
     set access_token_enc = p_access_enc, access_expires_at = p_expires_at
   where c.id = p_connection and c.revoked_at is null;
$$;

-- A lease, so the cron pass and "Sync now" never call Zoho at the same time.
create or replace function public.zoho_try_lock(p_connection uuid, p_seconds integer)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with locked as (
    update public.zoho_connections c
       set sync_locked_until = now() + make_interval(secs => least(greatest(p_seconds, 30), 900))
     where c.id = p_connection and c.revoked_at is null
       and (c.sync_locked_until is null or c.sync_locked_until < now())
    returning 1
  )
  select exists (select 1 from locked);
$$;

-- p_error '' means the pass ended without an error.
create or replace function public.zoho_unlock(p_connection uuid, p_api_calls integer, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.zoho_connections c
     set sync_locked_until = null,
         api_calls_today = case when c.api_calls_day = current_date
                                then c.api_calls_today + p_api_calls else p_api_calls end,
         api_calls_day = current_date,
         last_error = nullif(p_error, ''),
         last_synced_at = case when nullif(p_error, '') is null then now() else c.last_synced_at end
   where c.id = p_connection;
$$;

-- Records a write's progress. `unknown` is the claim made just before sending,
-- and only a queued or in-flight write can be claimed; an outcome applies only
-- to a claimed write. False means nothing changed (cancelled meanwhile, or
-- gone), so the caller must not send. A confirmed write links our payment to
-- the Zoho payment, which also takes it out of the invoice's "settled" row.
create or replace function public.zoho_set_write_status(
  p_write uuid,
  p_status public.zoho_write_status,
  p_zoho_payment_id text default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_write public.zoho_writes;
begin
  update public.zoho_writes w
     set status = p_status,
         zoho_payment_id = coalesce(p_zoho_payment_id, w.zoho_payment_id),
         last_error = p_error,
         -- One attempt per pass, counted at the marker set just before the
         -- request; the outcome that follows is not a second attempt.
         attempts = w.attempts + case when p_status = 'unknown' and w.status <> 'unknown' then 1 else 0 end
   where w.id = p_write
     and w.status = any (case when p_status = 'unknown'
                              then array['queued', 'unknown']::public.zoho_write_status[]
                              else array['unknown']::public.zoho_write_status[] end)
  returning * into v_write;
  if v_write.id is null then
    return false;
  end if;

  if p_status = 'confirmed' and p_zoho_payment_id is not null then
    update public.payments p
       set source = 'zoho', source_ref = 'payment:' || p_zoho_payment_id
     where p.id = v_write.payment_id and p.source_ref is null;
  end if;
  perform app.zoho_resettle(v_write.invoice_id);
  return true;
end;
$$;

-- Keeps an invoice's "<id>#settled" payment equal to what Zoho says is settled,
-- less the payments of ours Zoho may already hold: those linked to a Zoho
-- payment, and those whose write is `unknown` (posted, outcome unclear). Either
-- way the invoice's paid total here then equals Zoho's. Settled amounts come
-- from the last sync, kept in app.zoho_invoice_settled.
create table app.zoho_invoice_settled (
  invoice_id   uuid primary key references public.invoices (id) on delete cascade,
  settled      numeric(15, 2) not null check (settled >= 0),
  last_paid_on date,
  updated_at   timestamptz not null default now()
);
alter table app.zoho_invoice_settled enable row level security;
revoke all on app.zoho_invoice_settled from public, anon, authenticated;

create or replace function app.zoho_resettle(p_invoice uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
  v_settled app.zoho_invoice_settled;
  v_linked  numeric(15, 2);
  v_pending numeric(15, 2);
  v_rest    numeric(15, 2);
  v_ref     text;
begin
  select * into v_invoice from public.invoices i where i.id = p_invoice;
  select * into v_settled from app.zoho_invoice_settled s where s.invoice_id = p_invoice;
  if v_invoice.id is null or v_settled.invoice_id is null then
    return 'none';
  end if;
  v_ref := v_invoice.source_ref || '#settled';

  select coalesce(sum(p.amount), 0) into v_linked
    from public.payments p
   where p.invoice_id = p_invoice and p.source = 'zoho' and p.source_ref like 'payment:%';
  select coalesce(sum(p.amount), 0) into v_pending
    from public.payments p
    join public.zoho_writes w on w.payment_id = p.id and w.status = 'unknown'
   where p.invoice_id = p_invoice and p.source_ref is null;
  v_rest := v_settled.settled - v_linked - v_pending;

  if v_rest <= 0 then
    delete from public.payments p
     where p.invoice_id = p_invoice and p.source = 'zoho' and p.source_ref = v_ref;
    return case when v_settled.settled < v_linked then 'short' when found then 'removed' else 'none' end;
  end if;

  update public.payments p
     set amount = v_rest, paid_on = coalesce(v_settled.last_paid_on, p.paid_on)
   where p.invoice_id = p_invoice and p.source = 'zoho' and p.source_ref = v_ref
     and (p.amount, p.paid_on) is distinct from (v_rest, coalesce(v_settled.last_paid_on, p.paid_on));
  if found then
    return 'updated';
  end if;
  if exists (select 1 from public.payments p where p.org_id = v_invoice.org_id and p.source = 'zoho' and p.source_ref = v_ref) then
    return 'none';
  end if;

  insert into public.payments (org_id, invoice_id, amount, currency, paid_on, method, reference, source, source_ref)
  values (
    v_invoice.org_id, p_invoice, v_rest, v_invoice.currency,
    coalesce(v_settled.last_paid_on, current_date), 'Zoho Books',
    'Settled in Zoho Books (payments, credits and write-offs)', 'zoho', v_ref
  );
  return 'created';
end;
$$;

-- ---------------------------------------------------------------------------
-- Applying a sync batch
--
--   accounts  — by contact_id; else an unlinked account with the same
--               normalised name is linked; else created. Contacts are created
--               from Zoho's email and phone only for an account with none.
--   invoices  — by invoice_id; else an unlinked invoice with the same account
--               and number is linked (Zoho's amount wins); else created. The
--               invoice's account comes from customer_id, and is created from
--               the invoice's customer name when the contact hasn't synced.
--               Drafts are skipped. Void in Zoho → void here.
--   settled   — stored per invoice, then the "#settled" payment is re-derived.
--   voided    — invoice_ids Zoho no longer has (weekly reconcile).
-- Re-applying the same batch changes nothing.
-- ---------------------------------------------------------------------------
create or replace function public.zoho_apply_batch(p_connection uuid, p_batch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org        uuid;
  v_counts     jsonb := jsonb_build_object(
    'accounts_created', 0, 'accounts_linked', 0, 'accounts_updated', 0,
    'contacts_created', 0,
    'invoices_created', 0, 'invoices_linked', 0, 'invoices_updated', 0, 'invoices_voided', 0,
    'settled_changed', 0
  );
  v_skipped    jsonb := '[]'::jsonb;
  v_item       jsonb;
  v_account    public.accounts;
  v_invoice    public.invoices;
  v_account_id uuid;
  v_term       int;
  v_issue      date;
  v_due        date;
  v_amount     numeric(15, 2);
  v_settled    numeric(15, 2);
  v_ref        text;
  v_status     public.invoice_status;
  v_outcome    text;
begin
  select c.org_id into v_org
    from public.zoho_connections c
   where c.id = p_connection and c.revoked_at is null;
  if v_org is null then
    raise exception 'connection_revoked';
  end if;

  -- Accounts ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'accounts', '[]'::jsonb)) loop
    select z.o_account, z.io_counts, z.io_skipped into v_account_id, v_counts, v_skipped
      from app.zoho_account(v_org, v_item, v_counts, v_skipped) z;
  end loop;

  -- Invoices ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'invoices', '[]'::jsonb)) loop
    v_ref := v_item ->> 'source_ref';

    if v_item ->> 'status' = 'draft' then
      continue;
    end if;

    select z.o_account, z.io_counts, z.io_skipped into v_account_id, v_counts, v_skipped
      from app.zoho_account(v_org, jsonb_build_object(
        'source_ref', v_item ->> 'customer_ref',
        'name', v_item ->> 'customer_name',
        'email', v_item ->> 'email',
        'from_invoice', true
      ), v_counts, v_skipped) z;
    if v_account_id is null then
      continue;
    end if;

    v_amount  := (v_item ->> 'amount')::numeric(15, 2);
    v_settled := greatest(least((v_item ->> 'settled')::numeric(15, 2), v_amount), 0);
    v_issue   := (v_item ->> 'issue_date')::date;
    v_due     := greatest(coalesce((v_item ->> 'due_date')::date, v_issue), v_issue);
    v_status  := case when v_item ->> 'status' = 'void' then 'void' else 'open' end;

    if v_amount is null or v_amount <= 0 then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'invoice', 'ref', v_item ->> 'invoice_number', 'reason', 'The invoice total is zero.');
      continue;
    end if;

    select * into v_invoice from public.invoices i
     where i.org_id = v_org and i.source = 'zoho' and i.source_ref = v_ref;

    if v_invoice.id is not null then
      if v_invoice.currency <> (v_item ->> 'currency') then
        v_skipped := v_skipped || jsonb_build_object(
          'kind', 'invoice', 'ref', v_item ->> 'invoice_number',
          'reason', 'The currency changed in Zoho. Payments here are in the old currency, so it was left as it was.');
        continue;
      end if;
      update public.invoices i
         set account_id = v_account_id, invoice_number = v_item ->> 'invoice_number',
             amount = v_amount, issue_date = v_issue, due_date = v_due,
             -- Zoho's void wins; an invoice un-voided in Zoho reopens. Statuses
             -- people set here (written off, disputed) are otherwise kept.
             status = case when v_status = 'void' then 'void'
                           when i.status = 'void' then 'open' else i.status end
       where i.id = v_invoice.id
         and (i.account_id, i.invoice_number, i.amount, i.issue_date, i.due_date, (i.status = 'void'))
             is distinct from
             (v_account_id, v_item ->> 'invoice_number', v_amount, v_issue, v_due, (v_status = 'void'));
      if found then
        v_counts := jsonb_set(v_counts, '{invoices_updated}', to_jsonb((v_counts ->> 'invoices_updated')::int + 1));
      end if;
    else
      select * into v_invoice from public.invoices i
       where i.org_id = v_org and i.account_id = v_account_id and i.source_ref is null
         and i.invoice_number_normalized = app.normalize_invoice_number(v_item ->> 'invoice_number');

      if v_invoice.id is not null then
        if v_invoice.currency <> (v_item ->> 'currency') then
          v_skipped := v_skipped || jsonb_build_object(
            'kind', 'invoice', 'ref', v_item ->> 'invoice_number',
            'reason', 'An invoice with this number exists here in another currency.');
          continue;
        end if;
        update public.invoices i
           set source = 'zoho', source_ref = v_ref, amount = v_amount, issue_date = v_issue,
               due_date = v_due,
               -- The same rule as the update above, so a second identical batch changes nothing.
               status = case when v_status = 'void' then 'void'
                             when i.status = 'void' then 'open' else i.status end
         where i.id = v_invoice.id;
        select * into v_account from public.accounts a where a.id = v_account_id;
        perform app.log_activity(
          v_account, 'invoice_edited',
          format('%s linked to Zoho Books', v_invoice.invoice_number),
          case when v_invoice.amount <> v_amount
               then format('Amount taken from Zoho Books: %s (was %s).', v_amount, v_invoice.amount)
               else '' end
        );
        v_counts := jsonb_set(v_counts, '{invoices_linked}', to_jsonb((v_counts ->> 'invoices_linked')::int + 1));
      else
        if v_status = 'void' then
          continue;  -- No point creating an invoice only to void it.
        end if;
        insert into public.invoices (
          org_id, account_id, invoice_number, amount, currency, issue_date, due_date, source, source_ref
        )
        values (
          v_org, v_account_id, v_item ->> 'invoice_number', v_amount, v_item ->> 'currency',
          v_issue, v_due, 'zoho', v_ref
        );
        v_counts := jsonb_set(v_counts, '{invoices_created}', to_jsonb((v_counts ->> 'invoices_created')::int + 1));
      end if;
      select * into v_invoice from public.invoices i where i.org_id = v_org and i.source = 'zoho' and i.source_ref = v_ref;
    end if;

    -- What Zoho says is settled, then the payment row that carries it.
    insert into app.zoho_invoice_settled (invoice_id, settled, last_paid_on)
    values (v_invoice.id, v_settled, nullif(v_item ->> 'last_payment_date', '')::date)
    on conflict (invoice_id) do update
      set settled = excluded.settled, last_paid_on = excluded.last_paid_on, updated_at = now()
      where (app.zoho_invoice_settled.settled, app.zoho_invoice_settled.last_paid_on)
            is distinct from (excluded.settled, excluded.last_paid_on);
    v_outcome := app.zoho_resettle(v_invoice.id);
    if v_outcome in ('created', 'updated', 'removed') then
      v_counts := jsonb_set(v_counts, '{settled_changed}', to_jsonb((v_counts ->> 'settled_changed')::int + 1));
    elsif v_outcome = 'short' then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'payment', 'ref', v_item ->> 'invoice_number',
        'reason', 'Zoho shows less paid than the payments we posted. Was one deleted in Zoho?');
    end if;
  end loop;

  -- Deleted in Zoho (reconcile) -------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'voided', '[]'::jsonb)) loop
    for v_invoice in
      update public.invoices i
         set status = 'void'
       where i.org_id = v_org and i.source = 'zoho' and i.source_ref = v_item #>> '{}'
         and i.status <> 'void'
      returning *
    loop
      select * into v_account from public.accounts a where a.id = v_invoice.account_id;
      perform app.log_activity(
        v_account, 'invoice_edited',
        format('%s removed in Zoho Books', v_invoice.invoice_number),
        'Deleted in Zoho Books, so it is no longer chased.', 'warn'
      );
      v_counts := jsonb_set(v_counts, '{invoices_voided}', to_jsonb((v_counts ->> 'invoices_voided')::int + 1));
    end loop;
  end loop;

  -- Cursors: modified_since only moves forward; backfill is replaced when sent.
  insert into public.zoho_sync_cursors (connection_id, object_type, modified_since, backfill)
  select p_connection, kv.key,
         nullif(kv.value ->> 'modified_since', '')::timestamptz,
         kv.value -> 'backfill'
    from jsonb_each(coalesce(p_batch -> 'cursors', '{}'::jsonb)) kv
   where kv.key in ('contacts', 'invoices')
  on conflict (connection_id, object_type) do update
    set modified_since = greatest(public.zoho_sync_cursors.modified_since, excluded.modified_since),
        backfill = case when (p_batch -> 'cursors' -> excluded.object_type) ? 'backfill'
                        then excluded.backfill else public.zoho_sync_cursors.backfill end,
        updated_at = now();

  return v_counts || jsonb_build_object('skipped', v_skipped);
end;
$$;

-- Finds, links or creates the account for a Zoho contact, and adds to the
-- batch's counters and skips as it goes.
create or replace function app.zoho_account(
  p_org uuid, p_item jsonb, inout io_counts jsonb, inout io_skipped jsonb, out o_account uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account public.accounts;
  v_ref     text := p_item ->> 'source_ref';
  v_name    text := nullif(btrim(p_item ->> 'name'), '');
  v_term    int  := nullif(p_item ->> 'term_days', '')::int;
  v_from_invoice boolean := coalesce((p_item ->> 'from_invoice')::boolean, false);
begin
  if v_term is not null and v_term <= 0 then v_term := null; end if;

  select * into v_account from public.accounts a
   where a.org_id = p_org and a.source = 'zoho' and a.source_ref = v_ref;

  if v_account.id is not null then
    if v_from_invoice then
      o_account := v_account.id;  -- The contact sync owns name and terms.
      return;
    end if;
    begin
      update public.accounts a
         set name = coalesce(v_name, a.name), last_synced_at = now(),
             term_days = coalesce(v_term, a.term_days),
             terms_preset = case coalesce(v_term, a.term_days)
                              when 30 then 'net_30' when 45 then 'net_45' else 'custom' end
       where a.id = v_account.id
         and (a.name is distinct from coalesce(v_name, a.name)
              or (v_term is not null and a.term_days is distinct from v_term));
      if found then
        io_counts := jsonb_set(io_counts, '{accounts_updated}', to_jsonb((io_counts ->> 'accounts_updated')::int + 1));
      end if;
    exception when unique_violation then
      io_skipped := io_skipped || jsonb_build_object(
        'kind', 'account', 'ref', v_name,
        'reason', 'Renamed in Zoho to a name another account already uses.');
    end;
  else
    if v_name is null then
      io_skipped := io_skipped || jsonb_build_object(
        'kind', 'account', 'ref', v_ref, 'reason', 'The Zoho contact has no name.');
      return;
    end if;

    select * into v_account from public.accounts a
     where a.org_id = p_org and a.name_normalized = app.normalize_account_name(v_name);
    if v_account.id is not null and v_account.source_ref is not null then
      io_skipped := io_skipped || jsonb_build_object(
        'kind', 'account', 'ref', v_name,
        'reason', format('Already linked to %s under this name.', v_account.source));
      return;
    end if;

    if v_account.id is not null then
      update public.accounts a
         set source = 'zoho', source_ref = v_ref, last_synced_at = now(),
             term_days = coalesce(v_term, a.term_days),
             terms_preset = case coalesce(v_term, a.term_days)
                              when 30 then 'net_30' when 45 then 'net_45' else 'custom' end
       where a.id = v_account.id
      returning * into v_account;
      io_counts := jsonb_set(io_counts, '{accounts_linked}', to_jsonb((io_counts ->> 'accounts_linked')::int + 1));
    else
      insert into public.accounts (org_id, name, term_days, terms_preset, source, source_ref, last_synced_at)
      values (
        p_org, v_name, coalesce(v_term, 30),
        case coalesce(v_term, 30) when 30 then 'net_30' when 45 then 'net_45' else 'custom' end,
        'zoho', v_ref, now()
      )
      returning * into v_account;
      io_counts := jsonb_set(io_counts, '{accounts_created}', to_jsonb((io_counts ->> 'accounts_created')::int + 1));
    end if;
  end if;

  -- A first contact from Zoho's email and phone, only for an account with none.
  if (nullif(btrim(p_item ->> 'email'), '') is not null or nullif(btrim(p_item ->> 'phone'), '') is not null)
     and not exists (select 1 from public.contacts c where c.account_id = v_account.id) then
    -- Email is on only when there is an address (contacts_channel_reachable);
    -- WhatsApp and SMS stay off until someone confirms the number.
    insert into public.contacts (org_id, account_id, name, email, phone, priority, channel_email)
    values (
      p_org, v_account.id, coalesce(nullif(btrim(p_item ->> 'contact_person'), ''), 'Accounts'),
      lower(nullif(btrim(p_item ->> 'email'), '')), nullif(btrim(p_item ->> 'phone'), ''), 'P0',
      nullif(btrim(p_item ->> 'email'), '') is not null
    );
    io_counts := jsonb_set(io_counts, '{contacts_created}', to_jsonb((io_counts ->> 'contacts_created')::int + 1));
  end if;

  o_account := v_account.id;
end;
$$;

-- Service-role functions: never callable with a user session.
revoke execute on function app.zoho_account(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function app.zoho_resettle(uuid) from public, anon, authenticated;
revoke execute on function public.zoho_finish_connect(text, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke execute on function public.zoho_set_organization(uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.zoho_store_access_token(uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.zoho_try_lock(uuid, integer) from public, anon, authenticated;
revoke execute on function public.zoho_unlock(uuid, integer, text) from public, anon, authenticated;
revoke execute on function public.zoho_set_write_status(uuid, public.zoho_write_status, text, text) from public, anon, authenticated;
revoke execute on function public.zoho_apply_batch(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.zoho_finish_connect(text, text, text, text, timestamptz, text) to service_role;
grant execute on function public.zoho_set_organization(uuid, text, text, text) to service_role;
grant execute on function public.zoho_store_access_token(uuid, text, timestamptz) to service_role;
grant execute on function public.zoho_try_lock(uuid, integer) to service_role;
grant execute on function public.zoho_unlock(uuid, integer, text) to service_role;
grant execute on function public.zoho_set_write_status(uuid, public.zoho_write_status, text, text) to service_role;
grant execute on function public.zoho_apply_batch(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Cron: every 15 minutes, offset from the Tally pass. A pass with nothing
-- changed costs about two API calls per connection.
-- ---------------------------------------------------------------------------
select cron.schedule(
  'zoho-sync',
  '7-59/15 * * * *',
  $cron$ select app.cron_post('/api/v1/internal/zoho/sync', 240000) $cron$
);
