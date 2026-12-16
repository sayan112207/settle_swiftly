-- QuickBooks Online integration: OAuth connections, sync state, write-back
-- queue, and the function that applies a sync batch.
--
-- Modelled on 20261205120000_zoho_books_integration.sql, and kept in step with
-- it on purpose: the same settled-amount money model, the same approval step
-- before anything is written to the customer's books, the same lease and
-- cursors. Where QuickBooks differs, the comment says so.
--
-- QuickBooks is a cloud API, so there is no connector: the app holds an OAuth
-- refresh token per org and calls Intuit directly. Tokens are encrypted by the
-- app (AES-256-GCM, key in QUICKBOOKS_TOKEN_KEY) before they reach this
-- database. Unlike Zoho, Intuit may hand back a new refresh token on every
-- refresh, so the stored one is replaced with compare-and-swap
-- (quickbooks_store_tokens) and two refreshes can't overwrite each other.
--
-- How QuickBooks records map (ids are per company, the "realm"):
--   Customer            → account,  source_ref = Customer.Id
--   Invoice             → invoice,  source_ref = Invoice.Id
--   what's been settled → one payment per invoice, source_ref = '<Invoice.Id>#settled'
--   our payment posted  → that payment, source_ref = 'payment:<Payment.Id>'
--
-- "Settled" is the invoice's TotalAmt minus its Balance: payments, credit
-- memos and anything else QuickBooks applied. The date on that row comes from
-- the newest QuickBooks payment linked to the invoice. See
-- docs/quickbooks-integration.md.

-- ---------------------------------------------------------------------------
-- Sources: any synced record carries the id it has in its source system.
-- Rewritten so the rule reads "synced ⇔ has a source_ref" for every source,
-- this one and those to come, instead of listing them.
-- ---------------------------------------------------------------------------
alter table public.accounts drop constraint if exists accounts_source_ref_present;
alter table public.accounts add constraint accounts_source_ref_present
  check ((source not in ('manual', 'import')) = (source_ref is not null));
alter table public.invoices drop constraint if exists invoices_source_ref_present;
alter table public.invoices add constraint invoices_source_ref_present
  check ((source not in ('manual', 'import')) = (source_ref is not null));
alter table public.payments drop constraint if exists payments_source_ref_present;
alter table public.payments add constraint payments_source_ref_present
  check ((source not in ('manual', 'import')) = (source_ref is not null));

-- ---------------------------------------------------------------------------
-- Connections
-- ---------------------------------------------------------------------------
create table public.quickbooks_connections (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  connected_by          uuid references auth.users (id) on delete set null,
  -- Intuit's sandbox and production are separate apps with separate hosts and
  -- keys. A connection keeps the one it was made in.
  environment           text not null check (environment in ('sandbox', 'production')),
  -- The QuickBooks company ("realm"), from the OAuth redirect. One consent is
  -- for exactly one company.
  realm_id              text not null check (realm_id ~ '^[0-9]{1,30}$'),
  company_name          text,
  -- Home currency, from the company's preferences. Write-back only posts in it.
  base_currency         char(3),
  multicurrency         boolean,
  -- Encrypted by the app: 'v1.<iv>.<ciphertext>', base64url. Never plaintext.
  refresh_token_enc     text not null check (refresh_token_enc like 'v1.%'),
  -- Intuit's hard limit on the refresh token; past it the owner reconnects.
  refresh_expires_at    timestamptz,
  access_token_enc      text check (access_token_enc like 'v1.%'),
  access_expires_at     timestamptz,
  scopes                text not null,
  -- Write-back default: the account payments are deposited to. Null leaves it
  -- to QuickBooks, which uses Undeposited Funds.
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
create unique index quickbooks_connections_one_live_per_org
  on public.quickbooks_connections (org_id) where revoked_at is null;

-- The OAuth `state` for a connect in progress: hashed, single use, 10 minutes.
create table public.quickbooks_oauth_states (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  created_by  uuid references auth.users (id) on delete set null,
  state_hash  text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Per object: where incremental sync resumes, and how far the first sync got.
create table public.quickbooks_sync_cursors (
  connection_id  uuid not null references public.quickbooks_connections (id) on delete cascade,
  object_type    text not null check (object_type in ('customers', 'invoices', 'payments')),
  -- MetaData.LastUpdatedTime reached. Only moves forward.
  modified_since timestamptz,
  -- First-sync progress: {"phase": "...", "page": n, "started": "..."}; null once done.
  backfill       jsonb,
  updated_at     timestamptz not null default now(),
  primary key (connection_id, object_type)
);

create table public.quickbooks_sync_runs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  connection_id uuid not null references public.quickbooks_connections (id) on delete cascade,
  kind          text not null check (kind in ('backfill', 'incremental', 'reconcile')),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  api_calls     integer not null default 0,
  counts        jsonb not null default '{}',
  error         text
);
create index quickbooks_sync_runs_connection_idx
  on public.quickbooks_sync_runs (connection_id, started_at desc);

-- ---------------------------------------------------------------------------
-- Write-back queue: payments recorded here, posted to QuickBooks as Payments
-- ---------------------------------------------------------------------------
create type public.quickbooks_write_status as enum (
  'awaiting_approval', 'queued', 'confirmed', 'failed', 'unknown', 'cancelled'
);

create table public.quickbooks_writes (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null references public.orgs (id) on delete cascade,
  connection_id          uuid not null references public.quickbooks_connections (id) on delete cascade,
  invoice_id             uuid not null references public.invoices (id) on delete cascade,
  payment_id             uuid not null references public.payments (id) on delete cascade,
  payload                jsonb not null,
  -- Sent as the payment's PaymentRefNum (21 characters at most in QuickBooks),
  -- so an uncertain write can be found before it is tried again.
  reference              text not null unique check (reference ~ '^SS-[0-9A-F]{12}$'),
  status                 public.quickbooks_write_status not null default 'awaiting_approval',
  created_by             uuid references auth.users (id) on delete set null,
  approved_by            uuid references auth.users (id) on delete set null,
  approved_at            timestamptz,
  quickbooks_payment_id  text,
  attempts               integer not null default 0,
  last_error             text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index quickbooks_writes_org_status_idx on public.quickbooks_writes (org_id, status);
-- A payment goes to QuickBooks once.
create unique index quickbooks_writes_one_per_payment
  on public.quickbooks_writes (payment_id) where status not in ('failed', 'cancelled');

-- ---------------------------------------------------------------------------
-- RLS: members read connection status, runs and writes, never token columns.
-- ---------------------------------------------------------------------------
alter table public.quickbooks_connections  enable row level security;
alter table public.quickbooks_oauth_states enable row level security;
alter table public.quickbooks_sync_cursors enable row level security;
alter table public.quickbooks_sync_runs    enable row level security;
alter table public.quickbooks_writes       enable row level security;

create policy quickbooks_sync_runs_read_member on public.quickbooks_sync_runs
  for select to authenticated using (app.is_org_member(org_id));
create policy quickbooks_writes_read_member on public.quickbooks_writes
  for select to authenticated using (app.is_org_member(org_id));
create policy quickbooks_connections_read_member on public.quickbooks_connections
  for select to authenticated using (app.is_org_member(org_id));
revoke all on public.quickbooks_connections from anon, authenticated;
grant select (id, org_id, environment, realm_id, company_name, base_currency, multicurrency,
              refresh_expires_at, deposit_account_id, api_calls_today, api_calls_day,
              last_synced_at, last_error, revoked_at, created_at)
  on public.quickbooks_connections to authenticated;
revoke all on public.quickbooks_oauth_states, public.quickbooks_sync_cursors from anon, authenticated;
-- Writes and runs change only through the functions below.
revoke insert, update, delete on public.quickbooks_writes, public.quickbooks_sync_runs from anon, authenticated;

create trigger quickbooks_connections_touch_updated_at
  before update on public.quickbooks_connections
  for each row execute function app.tg_touch_updated_at();
create trigger quickbooks_writes_touch_updated_at
  before update on public.quickbooks_writes
  for each row execute function app.tg_touch_updated_at();
-- Token ciphertext stays out of audit_log (see app.tg_audit's arguments).
create trigger quickbooks_connections_audit
  after insert or update or delete on public.quickbooks_connections
  for each row execute function app.tg_audit('refresh_token_enc', 'access_token_enc');
create trigger quickbooks_writes_audit
  after insert or update or delete on public.quickbooks_writes
  for each row execute function app.tg_audit();

-- ---------------------------------------------------------------------------
-- Settings (owners and admins), called with the user's session
-- ---------------------------------------------------------------------------

-- Starts a connect: stores the hashed OAuth state.
create or replace function public.quickbooks_begin_connect(
  p_org uuid, p_state_hash text, p_expires_at timestamptz
)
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
  delete from public.quickbooks_oauth_states s where s.org_id = p_org and s.expires_at < now();
  insert into public.quickbooks_oauth_states (org_id, created_by, state_hash, expires_at)
  values (p_org, auth.uid(), p_state_hash, p_expires_at);
end;
$$;
grant execute on function public.quickbooks_begin_connect(uuid, text, timestamptz) to authenticated;
revoke execute on function public.quickbooks_begin_connect(uuid, text, timestamptz) from public, anon;

-- Disconnects. The app revokes the token at Intuit first, best effort.
create or replace function public.quickbooks_disconnect(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  update public.quickbooks_connections c
     set revoked_at = now(), refresh_token_enc = 'v1.revoked', access_token_enc = null
   where c.org_id = p_org and c.revoked_at is null;
  update public.quickbooks_writes w
     set status = 'cancelled', last_error = 'QuickBooks was disconnected.'
   where w.org_id = p_org and w.status in ('awaiting_approval', 'queued');
  -- A consent started before the disconnect can't bring the connection back.
  update public.quickbooks_oauth_states s
     set used_at = now()
   where s.org_id = p_org and s.used_at is null;
end;
$$;
grant execute on function public.quickbooks_disconnect(uuid) to authenticated;
revoke execute on function public.quickbooks_disconnect(uuid) from public, anon;

-- Sets the QuickBooks account payments are deposited to (or clears it). The
-- app checks the id against the company's bank accounts first.
create or replace function public.quickbooks_set_deposit_account(p_org uuid, p_account_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  update public.quickbooks_connections c
     set deposit_account_id = nullif(btrim(p_account_id), '')
   where c.org_id = p_org and c.revoked_at is null;
  if not found then
    raise exception 'quickbooks_not_connected';
  end if;
end;
$$;
grant execute on function public.quickbooks_set_deposit_account(uuid, text) to authenticated;
revoke execute on function public.quickbooks_set_deposit_account(uuid, text) from public, anon;

-- Asks for a payment recorded here to be posted to QuickBooks. Any member can
-- ask; an owner or admin approves. The payload is built from our own records:
-- the browser chooses only the payment method, which the app has already
-- checked against the company's list.
create or replace function public.quickbooks_queue_payment(p_payment uuid, p_payment_method_id text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_invoice public.invoices;
  v_account public.accounts;
  v_conn    public.quickbooks_connections;
  v_method  text := nullif(btrim(p_payment_method_id), '');
  v_id      uuid := gen_random_uuid();
begin
  select * into v_payment from public.payments p where p.id = p_payment;
  if v_payment.id is null or not app.is_org_member(v_payment.org_id) then
    raise exception 'forbidden';
  end if;
  if v_payment.source = 'quickbooks' then
    raise exception 'payment_already_in_quickbooks';
  end if;
  if v_method is not null and v_method !~ '^[0-9]{1,30}$' then
    raise exception 'payment_method_invalid';
  end if;
  select * into v_conn from public.quickbooks_connections c
   where c.org_id = v_payment.org_id and c.revoked_at is null;
  if v_conn.id is null or v_conn.base_currency is null then
    raise exception 'quickbooks_not_connected';
  end if;

  select * into v_invoice from public.invoices i where i.id = v_payment.invoice_id;
  select * into v_account from public.accounts a where a.id = v_invoice.account_id;
  if v_invoice.source <> 'quickbooks' or v_account.source <> 'quickbooks' then
    raise exception 'invoice_not_from_quickbooks';
  end if;
  if v_invoice.status = 'void' then
    raise exception 'invoice_void';
  end if;
  -- A foreign-currency payment needs an exchange rate we don't hold.
  if v_conn.base_currency is distinct from v_payment.currency
     or v_invoice.currency is distinct from v_payment.currency then
    raise exception 'currency_not_supported';
  end if;
  if exists (
    select 1 from public.quickbooks_writes w
     where w.payment_id = v_payment.id and w.status not in ('failed', 'cancelled')
  ) then
    raise exception 'write_exists';
  end if;

  insert into public.quickbooks_writes (
    id, org_id, connection_id, invoice_id, payment_id, payload, reference, created_by
  )
  values (
    v_id, v_payment.org_id, v_conn.id, v_invoice.id, v_payment.id,
    jsonb_build_object(
      'customer_id', v_account.source_ref,
      'invoice_id', v_invoice.source_ref,
      'amount', to_char(v_payment.amount, 'FM999999999999990.00'),
      'date', v_payment.paid_on,
      'payment_method_id', v_method,
      'note', left(concat_ws(' ', 'Recorded in Settle Swiftly.', nullif(v_payment.reference, '')), 500)
    ),
    'SS-' || upper(left(replace(v_id::text, '-', ''), 12)),
    auth.uid()
  );
  return v_id;
end;
$$;
grant execute on function public.quickbooks_queue_payment(uuid, text) to authenticated;
revoke execute on function public.quickbooks_queue_payment(uuid, text) from public, anon;

create or replace function public.quickbooks_approve_write(p_write uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_write public.quickbooks_writes;
begin
  select * into v_write from public.quickbooks_writes w where w.id = p_write;
  if v_write.id is null
     or not app.has_org_role(v_write.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden';
  end if;
  -- Approve only a write that is still waiting, and only for the connection it
  -- was queued under: a reconnect in between means a fresh request.
  update public.quickbooks_writes w
     set status = 'queued', approved_by = auth.uid(), approved_at = now()
   where w.id = p_write and w.status = 'awaiting_approval'
     and exists (select 1 from public.quickbooks_connections c
                  where c.id = w.connection_id and c.revoked_at is null);
  if not found then
    raise exception 'write_not_awaiting_approval';
  end if;
end;
$$;
grant execute on function public.quickbooks_approve_write(uuid) to authenticated;
revoke execute on function public.quickbooks_approve_write(uuid) from public, anon;

-- ---------------------------------------------------------------------------
-- System (service role only)
-- ---------------------------------------------------------------------------

-- Finishes a connect: uses the state once and stores the encrypted tokens.
-- Any earlier live connection for the org is revoked. A workspace stays with
-- the QuickBooks company it first synced: QuickBooks ids are only unique
-- within one company, so mixing two would link the wrong records.
create or replace function public.quickbooks_finish_connect(
  p_state_hash          text,
  p_environment         text,
  p_realm_id            text,
  p_refresh_enc         text,
  p_refresh_expires_at  timestamptz,
  p_access_enc          text,
  p_access_expires_at   timestamptz,
  p_scopes              text
)
returns table (connection_id uuid, org_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state public.quickbooks_oauth_states;
  v_id    uuid;
begin
  update public.quickbooks_oauth_states s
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
  if exists (
    select 1 from public.quickbooks_connections c
     where c.org_id = v_state.org_id
       and (c.realm_id <> p_realm_id or c.environment <> p_environment)
       and exists (select 1 from public.invoices i
                    where i.org_id = v_state.org_id and i.source = 'quickbooks')
  ) then
    raise exception 'company_mismatch';
  end if;

  update public.quickbooks_connections c
     set revoked_at = now(), refresh_token_enc = 'v1.revoked', access_token_enc = null
   where c.org_id = v_state.org_id and c.revoked_at is null;
  -- Writes still waiting belonged to the old connection.
  update public.quickbooks_writes w
     set status = 'cancelled', last_error = 'QuickBooks was connected again.'
   where w.org_id = v_state.org_id and w.status in ('awaiting_approval', 'queued');

  insert into public.quickbooks_connections (
    org_id, connected_by, environment, realm_id, refresh_token_enc, refresh_expires_at,
    access_token_enc, access_expires_at, scopes
  )
  values (
    v_state.org_id, v_state.created_by, p_environment, p_realm_id, p_refresh_enc,
    p_refresh_expires_at, p_access_enc, p_access_expires_at, p_scopes
  )
  returning id into v_id;

  return query select v_id, v_state.org_id;
end;
$$;

-- Stores the company's name and home currency, read after connecting. The
-- currency can't change once invoices have synced: QuickBooks doesn't allow
-- it either, so a different answer means something is wrong.
create or replace function public.quickbooks_set_company(
  p_connection uuid, p_name text, p_currency text, p_multicurrency boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.quickbooks_connections c
     set company_name = nullif(btrim(p_name), ''),
         base_currency = upper(p_currency),
         multicurrency = p_multicurrency
   where c.id = p_connection and c.revoked_at is null
     and (c.base_currency is null or c.base_currency = upper(p_currency));
  if not found then
    raise exception 'currency_locked';
  end if;
end;
$$;

-- Replaces the stored tokens after a refresh, only if the refresh token is
-- still the one the caller started from. False means another refresh won the
-- race: the caller re-reads the connection and uses that token instead.
create or replace function public.quickbooks_store_tokens(
  p_connection          uuid,
  p_previous_refresh    text,
  p_refresh_enc         text,
  p_refresh_expires_at  timestamptz,
  p_access_enc          text,
  p_access_expires_at   timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.quickbooks_connections c
     set refresh_token_enc = p_refresh_enc,
         refresh_expires_at = coalesce(p_refresh_expires_at, c.refresh_expires_at),
         access_token_enc = p_access_enc,
         access_expires_at = p_access_expires_at
   where c.id = p_connection and c.revoked_at is null
     and c.refresh_token_enc = p_previous_refresh;
  return found;
end;
$$;

-- A lease, so the cron pass and "Sync now" never call QuickBooks at once.
create or replace function public.quickbooks_try_lock(p_connection uuid, p_seconds integer)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with locked as (
    update public.quickbooks_connections c
       set sync_locked_until = now() + make_interval(secs => least(greatest(p_seconds, 30), 900))
     where c.id = p_connection and c.revoked_at is null
       and (c.sync_locked_until is null or c.sync_locked_until < now())
    returning 1
  )
  select exists (select 1 from locked);
$$;

-- p_error '' means the pass ended without an error.
create or replace function public.quickbooks_unlock(p_connection uuid, p_api_calls integer, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.quickbooks_connections c
     set sync_locked_until = null,
         api_calls_today = case when c.api_calls_day = current_date
                                then c.api_calls_today + p_api_calls else p_api_calls end,
         api_calls_day = current_date,
         last_error = nullif(p_error, ''),
         last_synced_at = case when nullif(p_error, '') is null then now() else c.last_synced_at end
   where c.id = p_connection;
$$;

-- Records a write's progress. `unknown` is the claim made just before sending,
-- and only a queued or in-flight write of a live connection can be claimed;
-- an outcome applies only to a claimed write. False means nothing changed
-- (cancelled meanwhile, or gone), so the caller must not send. A confirmed
-- write links our payment to the QuickBooks payment, which also takes it out
-- of the invoice's "settled" row.
create or replace function public.quickbooks_set_write_status(
  p_write uuid,
  p_status public.quickbooks_write_status,
  p_quickbooks_payment_id text default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_write public.quickbooks_writes;
begin
  if p_status not in ('unknown', 'queued', 'confirmed', 'failed') then
    raise exception 'status_invalid';
  end if;
  update public.quickbooks_writes w
     set status = p_status,
         quickbooks_payment_id = coalesce(p_quickbooks_payment_id, w.quickbooks_payment_id),
         last_error = p_error,
         -- One attempt per pass, counted at the claim made just before the
         -- request; the outcome that follows is not a second attempt.
         attempts = w.attempts + case when p_status = 'unknown' and w.status <> 'unknown' then 1 else 0 end
   where w.id = p_write
     and w.status = any (case when p_status = 'unknown'
                              then array['queued', 'unknown']::public.quickbooks_write_status[]
                              else array['unknown']::public.quickbooks_write_status[] end)
     and (p_status <> 'unknown' or exists (
           select 1 from public.quickbooks_connections c
            where c.id = w.connection_id and c.revoked_at is null))
  returning * into v_write;
  if v_write.id is null then
    return false;
  end if;

  if p_status = 'confirmed' and p_quickbooks_payment_id is not null then
    update public.payments p
       set source = 'quickbooks', source_ref = 'payment:' || p_quickbooks_payment_id
     where p.id = v_write.payment_id and p.source_ref is null;
  end if;
  perform app.quickbooks_resettle(v_write.invoice_id);
  return true;
end;
$$;

-- What QuickBooks says is settled on each invoice, from the last sync.
create table app.quickbooks_invoice_settled (
  invoice_id   uuid primary key references public.invoices (id) on delete cascade,
  settled      numeric(15, 2) not null check (settled >= 0),
  -- The newest QuickBooks payment linked to the invoice; null until read.
  last_paid_on date,
  updated_at   timestamptz not null default now()
);
alter table app.quickbooks_invoice_settled enable row level security;
revoke all on app.quickbooks_invoice_settled from public, anon, authenticated;

-- Keeps an invoice's "<id>#settled" payment equal to what QuickBooks says is
-- settled, less the payments of ours QuickBooks may already hold: those linked
-- to a QuickBooks payment, and those whose write is `unknown` (posted, outcome
-- unclear). Either way the invoice's paid total here equals QuickBooks'.
create or replace function app.quickbooks_resettle(p_invoice uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
  v_settled app.quickbooks_invoice_settled;
  v_linked  numeric(15, 2);
  v_pending numeric(15, 2);
  v_rest    numeric(15, 2);
  v_ref     text;
  v_paid_on date;
begin
  select * into v_invoice from public.invoices i where i.id = p_invoice;
  select * into v_settled from app.quickbooks_invoice_settled s where s.invoice_id = p_invoice;
  if v_invoice.id is null or v_settled.invoice_id is null then
    return 'none';
  end if;
  v_ref := v_invoice.source_ref || '#settled';

  select coalesce(sum(p.amount), 0) into v_linked
    from public.payments p
   where p.invoice_id = p_invoice and p.source = 'quickbooks' and p.source_ref like 'payment:%';
  select coalesce(sum(p.amount), 0) into v_pending
    from public.payments p
    join public.quickbooks_writes w on w.payment_id = p.id and w.status = 'unknown'
   where p.invoice_id = p_invoice and p.source_ref is null;
  v_rest := v_settled.settled - v_linked - v_pending;

  if v_rest <= 0 then
    delete from public.payments p
     where p.invoice_id = p_invoice and p.source = 'quickbooks' and p.source_ref = v_ref;
    return case when v_settled.settled < v_linked then 'short' when found then 'removed' else 'none' end;
  end if;

  update public.payments p
     set amount = v_rest, paid_on = coalesce(v_settled.last_paid_on, p.paid_on)
   where p.invoice_id = p_invoice and p.source = 'quickbooks' and p.source_ref = v_ref
     and (p.amount, p.paid_on) is distinct from (v_rest, coalesce(v_settled.last_paid_on, p.paid_on));
  if found then
    return 'updated';
  end if;
  if exists (select 1 from public.payments p where p.org_id = v_invoice.org_id and p.source = 'quickbooks' and p.source_ref = v_ref) then
    return 'none';
  end if;

  -- No payment date yet: payments are read after invoices, and the dates
  -- read later in the same pass move this to the real one.
  v_paid_on := coalesce(v_settled.last_paid_on, current_date);
  insert into public.payments (org_id, invoice_id, amount, currency, paid_on, method, reference, source, source_ref)
  values (
    v_invoice.org_id, p_invoice, v_rest, v_invoice.currency, v_paid_on, 'QuickBooks',
    'Settled in QuickBooks (payments, credits and other adjustments)', 'quickbooks', v_ref
  );
  return 'created';
end;
$$;

-- ---------------------------------------------------------------------------
-- Applying a sync batch
--
--   accounts       — by Customer.Id; else an unlinked account with the same
--                    normalised name is linked; else created. A first contact
--                    comes from QuickBooks' email and phone, only for an
--                    account with none.
--   invoices       — by Invoice.Id; else an unlinked invoice with the same
--                    account and number is linked (QuickBooks' amount wins);
--                    else created. Account from CustomerRef, created from the
--                    invoice's customer name if the customer hasn't synced.
--                    status 'void' (QuickBooks zeroes a voided invoice) → void
--                    here; a void we made this way is undone if QuickBooks
--                    shows an amount again. A void typed here stays.
--   payment_dates  — the newest QuickBooks payment date per invoice, which
--                    dates the "#settled" row.
--   voided         — Invoice.Ids QuickBooks no longer has (weekly reconcile).
-- Re-applying the same batch changes nothing.
-- ---------------------------------------------------------------------------
create or replace function public.quickbooks_apply_batch(p_connection uuid, p_batch jsonb)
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
  v_issue      date;
  v_due        date;
  v_amount     numeric(15, 2);
  v_settled    numeric(15, 2);
  v_ref        text;
  v_void       boolean;
  v_paid_on    date;
  v_outcome    text;
begin
  select c.org_id into v_org
    from public.quickbooks_connections c
   where c.id = p_connection and c.revoked_at is null;
  if v_org is null then
    raise exception 'connection_revoked';
  end if;

  -- Accounts ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'accounts', '[]'::jsonb)) loop
    select q.o_account, q.io_counts, q.io_skipped into v_account_id, v_counts, v_skipped
      from app.quickbooks_account(v_org, v_item, v_counts, v_skipped) q;
  end loop;

  -- Invoices ---------------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'invoices', '[]'::jsonb)) loop
    v_ref    := v_item ->> 'source_ref';
    v_void   := v_item ->> 'status' = 'void';
    v_amount := (v_item ->> 'amount')::numeric(15, 2);
    v_issue  := (v_item ->> 'issue_date')::date;
    v_due    := greatest(coalesce((v_item ->> 'due_date')::date, v_issue), v_issue);

    select * into v_invoice from public.invoices i
     where i.org_id = v_org and i.source = 'quickbooks' and i.source_ref = v_ref;

    -- Voided in QuickBooks: void the invoice we hold, keep its amount (a
    -- voided QuickBooks invoice shows zero), and drop the settled row.
    if v_void then
      if v_invoice.id is not null and v_invoice.status <> 'void' then
        update public.invoices i
           set status = 'void', source_voided_at = now()
         where i.id = v_invoice.id;
        select * into v_account from public.accounts a where a.id = v_invoice.account_id;
        perform app.log_activity(
          v_account, 'invoice_edited',
          format('%s voided in QuickBooks', v_invoice.invoice_number),
          'Voided in QuickBooks, so it is no longer chased.', 'warn'
        );
        v_counts := jsonb_set(v_counts, '{invoices_voided}', to_jsonb((v_counts ->> 'invoices_voided')::int + 1));
      end if;
      if v_invoice.id is not null then
        update app.quickbooks_invoice_settled s
           set settled = 0, updated_at = now()
         where s.invoice_id = v_invoice.id and s.settled <> 0;
        v_outcome := app.quickbooks_resettle(v_invoice.id);
        if v_outcome in ('created', 'updated', 'removed') then
          v_counts := jsonb_set(v_counts, '{settled_changed}', to_jsonb((v_counts ->> 'settled_changed')::int + 1));
        end if;
      end if;
      continue;  -- Nothing to create for an invoice that is already void.
    end if;

    if v_amount is null or v_amount <= 0 then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'invoice', 'ref', v_item ->> 'invoice_number', 'reason', 'The invoice total is zero.');
      continue;
    end if;
    v_settled := greatest(least((v_item ->> 'settled')::numeric(15, 2), v_amount), 0);

    select q.o_account, q.io_counts, q.io_skipped into v_account_id, v_counts, v_skipped
      from app.quickbooks_account(v_org, jsonb_build_object(
        'source_ref', v_item ->> 'customer_ref',
        'name', v_item ->> 'customer_name',
        'email', v_item ->> 'email',
        'from_invoice', true
      ), v_counts, v_skipped) q;
    if v_account_id is null then
      continue;
    end if;

    if v_invoice.id is not null then
      if v_invoice.currency <> (v_item ->> 'currency') then
        v_skipped := v_skipped || jsonb_build_object(
          'kind', 'invoice', 'ref', v_item ->> 'invoice_number',
          'reason', 'The currency changed in QuickBooks. Payments here are in the old currency, so it was left as it was.');
        continue;
      end if;
      update public.invoices i
         set account_id = v_account_id, invoice_number = v_item ->> 'invoice_number',
             amount = v_amount, issue_date = v_issue, due_date = v_due,
             -- Reopen only a void that QuickBooks caused. Statuses people set
             -- here (written off, disputed, a void typed here) are kept.
             status = case when i.status = 'void' and i.source_voided_at is not null
                           then 'open' else i.status end,
             source_voided_at = case when i.status = 'void' and i.source_voided_at is not null
                                     then null else i.source_voided_at end
       where i.id = v_invoice.id
         and ((i.account_id, i.invoice_number, i.amount, i.issue_date, i.due_date)
              is distinct from (v_account_id, v_item ->> 'invoice_number', v_amount, v_issue, v_due)
              or (i.status = 'void' and i.source_voided_at is not null));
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
           set source = 'quickbooks', source_ref = v_ref, amount = v_amount, issue_date = v_issue,
               due_date = v_due
         where i.id = v_invoice.id;
        select * into v_account from public.accounts a where a.id = v_account_id;
        perform app.log_activity(
          v_account, 'invoice_edited',
          format('%s linked to QuickBooks', v_invoice.invoice_number),
          case when v_invoice.amount <> v_amount
               then format('Amount taken from QuickBooks: %s (was %s).', v_amount, v_invoice.amount)
               else '' end
        );
        v_counts := jsonb_set(v_counts, '{invoices_linked}', to_jsonb((v_counts ->> 'invoices_linked')::int + 1));
      else
        insert into public.invoices (
          org_id, account_id, invoice_number, amount, currency, issue_date, due_date, source, source_ref
        )
        values (
          v_org, v_account_id, v_item ->> 'invoice_number', v_amount, v_item ->> 'currency',
          v_issue, v_due, 'quickbooks', v_ref
        );
        v_counts := jsonb_set(v_counts, '{invoices_created}', to_jsonb((v_counts ->> 'invoices_created')::int + 1));
      end if;
      select * into v_invoice from public.invoices i
       where i.org_id = v_org and i.source = 'quickbooks' and i.source_ref = v_ref;
    end if;

    -- What QuickBooks says is settled, then the payment row that carries it.
    -- The payment date is kept: only payment_dates sets it.
    insert into app.quickbooks_invoice_settled (invoice_id, settled)
    values (v_invoice.id, v_settled)
    on conflict (invoice_id) do update
      set settled = excluded.settled, updated_at = now()
      where app.quickbooks_invoice_settled.settled is distinct from excluded.settled;
    v_outcome := app.quickbooks_resettle(v_invoice.id);
    if v_outcome in ('created', 'updated', 'removed') then
      v_counts := jsonb_set(v_counts, '{settled_changed}', to_jsonb((v_counts ->> 'settled_changed')::int + 1));
    elsif v_outcome = 'short' then
      v_skipped := v_skipped || jsonb_build_object(
        'kind', 'payment', 'ref', v_item ->> 'invoice_number',
        'reason', 'QuickBooks shows less paid than the payments we posted. Was one deleted in QuickBooks?');
    end if;
  end loop;

  -- Payment dates ----------------------------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'payment_dates', '[]'::jsonb)) loop
    v_paid_on := (v_item ->> 'paid_on')::date;
    select * into v_invoice from public.invoices i
     where i.org_id = v_org and i.source = 'quickbooks' and i.source_ref = v_item ->> 'invoice_ref';
    if v_invoice.id is null or v_paid_on is null then
      continue;  -- An invoice we don't hold (outside the backfill window, or skipped).
    end if;
    update app.quickbooks_invoice_settled s
       set last_paid_on = v_paid_on, updated_at = now()
     where s.invoice_id = v_invoice.id
       and (s.last_paid_on is null or s.last_paid_on < v_paid_on);
    if found then
      v_outcome := app.quickbooks_resettle(v_invoice.id);
      if v_outcome in ('created', 'updated', 'removed') then
        v_counts := jsonb_set(v_counts, '{settled_changed}', to_jsonb((v_counts ->> 'settled_changed')::int + 1));
      end if;
    end if;
  end loop;

  -- Deleted in QuickBooks (reconcile) --------------------------------------
  for v_item in select * from jsonb_array_elements(coalesce(p_batch -> 'voided', '[]'::jsonb)) loop
    for v_invoice in
      update public.invoices i
         set status = 'void', source_voided_at = now()
       where i.org_id = v_org and i.source = 'quickbooks' and i.source_ref = v_item #>> '{}'
         and i.status <> 'void'
      returning *
    loop
      select * into v_account from public.accounts a where a.id = v_invoice.account_id;
      perform app.log_activity(
        v_account, 'invoice_edited',
        format('%s removed in QuickBooks', v_invoice.invoice_number),
        'Deleted in QuickBooks, so it is no longer chased.', 'warn'
      );
      v_counts := jsonb_set(v_counts, '{invoices_voided}', to_jsonb((v_counts ->> 'invoices_voided')::int + 1));
    end loop;
  end loop;

  -- Cursors: modified_since only moves forward; backfill is replaced when sent.
  insert into public.quickbooks_sync_cursors (connection_id, object_type, modified_since, backfill)
  select p_connection, kv.key,
         nullif(kv.value ->> 'modified_since', '')::timestamptz,
         kv.value -> 'backfill'
    from jsonb_each(coalesce(p_batch -> 'cursors', '{}'::jsonb)) kv
   where kv.key in ('customers', 'invoices', 'payments')
  on conflict (connection_id, object_type) do update
    set modified_since = greatest(public.quickbooks_sync_cursors.modified_since, excluded.modified_since),
        backfill = case when (p_batch -> 'cursors' -> excluded.object_type) ? 'backfill'
                        then excluded.backfill else public.quickbooks_sync_cursors.backfill end,
        updated_at = now();

  return v_counts || jsonb_build_object('skipped', v_skipped);
end;
$$;

-- Finds, links or creates the account for a QuickBooks customer, and adds to
-- the batch's counters and skips as it goes.
create or replace function app.quickbooks_account(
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
   where a.org_id = p_org and a.source = 'quickbooks' and a.source_ref = v_ref;

  if v_account.id is not null then
    if v_from_invoice then
      o_account := v_account.id;  -- The customer sync owns name and terms.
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
        'reason', 'Renamed in QuickBooks to a name another account already uses.');
    end;
  else
    if v_name is null then
      io_skipped := io_skipped || jsonb_build_object(
        'kind', 'account', 'ref', v_ref, 'reason', 'The QuickBooks customer has no name.');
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
         set source = 'quickbooks', source_ref = v_ref, last_synced_at = now(),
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
        'quickbooks', v_ref, now()
      )
      returning * into v_account;
      io_counts := jsonb_set(io_counts, '{accounts_created}', to_jsonb((io_counts ->> 'accounts_created')::int + 1));
    end if;
  end if;

  -- A first contact from QuickBooks' email and phone, only for an account with none.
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
revoke execute on function app.quickbooks_account(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function app.quickbooks_resettle(uuid) from public, anon, authenticated;
revoke execute on function public.quickbooks_finish_connect(text, text, text, text, timestamptz, text, timestamptz, text) from public, anon, authenticated;
revoke execute on function public.quickbooks_set_company(uuid, text, text, boolean) from public, anon, authenticated;
revoke execute on function public.quickbooks_store_tokens(uuid, text, text, timestamptz, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.quickbooks_try_lock(uuid, integer) from public, anon, authenticated;
revoke execute on function public.quickbooks_unlock(uuid, integer, text) from public, anon, authenticated;
revoke execute on function public.quickbooks_set_write_status(uuid, public.quickbooks_write_status, text, text) from public, anon, authenticated;
revoke execute on function public.quickbooks_apply_batch(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.quickbooks_finish_connect(text, text, text, text, timestamptz, text, timestamptz, text) to service_role;
grant execute on function public.quickbooks_set_company(uuid, text, text, boolean) to service_role;
grant execute on function public.quickbooks_store_tokens(uuid, text, text, timestamptz, text, timestamptz) to service_role;
grant execute on function public.quickbooks_try_lock(uuid, integer) to service_role;
grant execute on function public.quickbooks_unlock(uuid, integer, text) to service_role;
grant execute on function public.quickbooks_set_write_status(uuid, public.quickbooks_write_status, text, text) to service_role;
grant execute on function public.quickbooks_apply_batch(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Cron: every 15 minutes, offset from the Tally and Zoho passes. A pass with
-- nothing changed costs three API calls per connection.
-- ---------------------------------------------------------------------------
select cron.schedule(
  'quickbooks-sync',
  '11-59/15 * * * *',
  $cron$ select app.cron_post('/api/v1/internal/quickbooks/sync', 240000) $cron$
);
