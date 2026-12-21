-- Legal escalation and the matter record: tables, RLS and storage.
-- Contract: docs/legal-contract.md. The RPCs are in the next migration.
--
-- Two audiences share one record:
--   the business  — org members, scoped by org_id like the rest of the schema;
--   the advocate  — a signed-in user linked through advocate_users, who is
--                   never an org member and sees only matters assigned to them.
--
-- Advocates live in public.advocates. The list endpoint reads the active rows
-- live, so adding a lawyer is one insert (Supabase dashboard or SQL editor)
-- and they appear on the next page load. See docs/legal-contract.md §8.
--
-- Authenticated users have no insert/update/delete grants on these tables.
-- Every write goes through a security-definer RPC, which is where the rules in
-- contract §5 live; the record is append-only.

-- ---------------------------------------------------------------------------
-- Seller facts for the statutory routes (contract §5.2). Admins set them.
-- ---------------------------------------------------------------------------
alter table public.orgs
  add column udyam_registered boolean not null default false,
  add column enterprise_size  text check (enterprise_size in ('micro', 'small', 'medium')),
  add column is_trader        boolean not null default false;

-- ---------------------------------------------------------------------------
-- Advocates: the directory. Facts only — no ratings, rankings or success
-- rates (Bar Council rules restrict advocate advertising).
-- ---------------------------------------------------------------------------
create table public.advocates (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (btrim(name) <> ''),
  enrolment_number text not null unique check (btrim(enrolment_number) <> ''),
  practice         text not null check (btrim(practice) <> ''),
  location         text not null check (btrim(location) <> ''),
  -- Where they practise, e.g. 'Bengaluru · Karnataka'. The list header names it.
  jurisdiction     text not null check (btrim(jurisdiction) <> ''),
  notice_fee       numeric(15, 2) not null check (notice_fee >= 0),
  responds_in_days int not null check (responds_in_days > 0),
  languages        text[] not null check (cardinality(languages) >= 1),
  facts            text[] not null default '{}',
  note             text not null check (btrim(note) <> ''),
  -- Inactive advocates stop being offered for new matters; their existing
  -- matters and portal access carry on.
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Links a login to an advocate. One advocate may have several logins.
create table public.advocate_users (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  advocate_id uuid not null references public.advocates (id) on delete restrict,
  created_at  timestamptz not null default now()
);

create index advocate_users_advocate_idx on public.advocate_users (advocate_id);

create or replace function app.current_advocate_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select au.advocate_id from public.advocate_users au where au.user_id = auth.uid();
$$;

grant execute on function app.current_advocate_id() to authenticated;

-- ---------------------------------------------------------------------------
-- Matters
-- ---------------------------------------------------------------------------
create type public.matter_route as enum (
  'section_43bh_notice', 'msefc_reference', 'advocate_notice', 'summary_suit'
);

create type public.matter_stage as enum (
  'awaiting_acceptance', 'notice_drafting', 'notice_issued', 'awaiting_response',
  'client_responded', 'recovered', 'closed'
);

create table public.matters (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs (id) on delete cascade,
  account_id         uuid not null,
  advocate_id        uuid references public.advocates (id) on delete restrict,
  route              public.matter_route not null,
  stage              public.matter_stage not null default 'awaiting_acceptance',
  demand_text        text not null check (char_length(btrim(demand_text)) between 20 and 4000),
  demand_period_days int check (demand_period_days > 0),
  -- The amount claimed when the matter opened. Later payments show on the
  -- linked invoices; the claim itself is part of the record.
  claim_amount       numeric(15, 2) not null check (claim_amount > 0),
  next_deadline_on   date,
  advocate_accepted  boolean not null default false,
  opened_by          uuid references auth.users (id) on delete set null,
  opened_on          date not null,
  closed_on          date,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint matters_account_fk foreign key (account_id, org_id)
    references public.accounts (id, org_id) on delete restrict,
  constraint matters_closed_on check ((stage in ('recovered', 'closed')) = (closed_on is not null)),
  constraint matters_id_org_key unique (id, org_id)
);

-- One open matter per customer account (contract §5.3). Also the backstop for
-- two escalations racing each other.
create unique index matters_one_open_per_account
  on public.matters (account_id) where stage not in ('recovered', 'closed');
create index matters_org_idx on public.matters (org_id, updated_at desc);
create index matters_advocate_idx on public.matters (advocate_id, updated_at desc);

create table public.matter_invoices (
  matter_id  uuid not null,
  invoice_id uuid not null,
  org_id     uuid not null,
  primary key (matter_id, invoice_id),
  constraint matter_invoices_matter_fk foreign key (matter_id, org_id)
    references public.matters (id, org_id) on delete cascade,
  constraint matter_invoices_invoice_fk foreign key (invoice_id, org_id)
    references public.invoices (id, org_id) on delete restrict
);

create index matter_invoices_invoice_idx on public.matter_invoices (invoice_id);

-- The thread: messages and events in one append-only list. Event labels are
-- composed on read from event_kind/event_stage/event_date, so the copy can
-- change without rewriting history.
create table public.matter_entries (
  id             uuid primary key default gen_random_uuid(),
  matter_id      uuid not null,
  org_id         uuid not null,
  type           text not null check (type in ('message', 'event')),
  -- Who wrote it or did it. author_name is a snapshot: the record shows the
  -- name as it was when the entry was made.
  author_role    text check (author_role in ('business', 'advocate')),
  author_user_id uuid references auth.users (id) on delete set null,
  author_name    text,
  body           text check (char_length(body) <= 5000),
  event_kind     text check (event_kind in (
    'opened', 'accepted', 'stage_changed', 'deadline_set', 'deadline_cleared'
  )),
  event_stage    public.matter_stage,
  event_date     date,
  -- One PATCH can add two events in one transaction; seq keeps them in the
  -- order they happened when the clock can't tell them apart.
  at             timestamptz not null default clock_timestamp(),
  seq            bigint generated always as identity,
  withdrawn_at   timestamptz,
  constraint matter_entries_matter_fk foreign key (matter_id, org_id)
    references public.matters (id, org_id) on delete cascade,
  constraint matter_entries_shape check (
    (type = 'message' and author_role is not null and author_name is not null
       and body is not null and event_kind is null)
    or (type = 'event' and event_kind is not null and body is null and withdrawn_at is null)
  )
);

create index matter_entries_matter_idx on public.matter_entries (matter_id, at, seq);

create table public.matter_documents (
  id            uuid primary key default gen_random_uuid(),
  matter_id     uuid not null,
  org_id        uuid not null,
  -- Null until a message carries it. Unattached uploads older than 24 hours
  -- may be garbage-collected (contract §5.7).
  entry_id      uuid references public.matter_entries (id) on delete restrict,
  name          text not null check (btrim(name) <> '' and char_length(name) <= 255),
  size_bytes    bigint not null check (size_bytes between 0 and 26214400),
  storage_key   text not null unique,
  added_by      text not null check (added_by in ('business', 'advocate')),
  added_by_user uuid references auth.users (id) on delete set null,
  added_at      timestamptz not null default now(),
  constraint matter_documents_matter_fk foreign key (matter_id, org_id)
    references public.matters (id, org_id) on delete cascade
);

create index matter_documents_matter_idx on public.matter_documents (matter_id, added_at);
create index matter_documents_entry_idx on public.matter_documents (entry_id);

create table public.matter_costs (
  id        uuid primary key default gen_random_uuid(),
  matter_id uuid not null,
  org_id    uuid not null,
  position  smallint not null,
  label     text not null check (btrim(label) <> ''),
  amount    numeric(15, 2) not null check (amount >= 0),
  paid_on   date,
  constraint matter_costs_matter_fk foreign key (matter_id, org_id)
    references public.matters (id, org_id) on delete cascade
);

create index matter_costs_matter_idx on public.matter_costs (matter_id, position);

-- When each advocate login last opened a matter; drives `unread`.
create table public.matter_reads (
  matter_id    uuid not null references public.matters (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  last_read_at timestamptz not null,
  primary key (matter_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Access helper. Security definer for the same reason as app.is_org_member:
-- the child-table policies ask about matters without re-entering its policy.
-- ---------------------------------------------------------------------------
create or replace function app.can_access_matter(p_matter uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matters m
    where m.id = p_matter
      and (app.is_org_member(m.org_id) or m.advocate_id = app.current_advocate_id())
  );
$$;

grant execute on function app.can_access_matter(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- RLS: reads only.
-- ---------------------------------------------------------------------------
alter table public.advocates        enable row level security;
alter table public.advocate_users   enable row level security;
alter table public.matters          enable row level security;
alter table public.matter_invoices  enable row level security;
alter table public.matter_entries   enable row level security;
alter table public.matter_documents enable row level security;
alter table public.matter_costs     enable row level security;
alter table public.matter_reads     enable row level security;

create policy advocates_select_active on public.advocates
  for select to authenticated using (active);

create policy advocate_users_select_own on public.advocate_users
  for select to authenticated using (user_id = auth.uid());

create policy matters_select on public.matters
  for select to authenticated
  using (app.is_org_member(org_id) or advocate_id = app.current_advocate_id());

create policy matter_invoices_select on public.matter_invoices
  for select to authenticated using (app.can_access_matter(matter_id));

create policy matter_entries_select on public.matter_entries
  for select to authenticated using (app.can_access_matter(matter_id));

create policy matter_documents_select on public.matter_documents
  for select to authenticated using (app.can_access_matter(matter_id));

create policy matter_costs_select on public.matter_costs
  for select to authenticated using (app.can_access_matter(matter_id));

create policy matter_reads_select_own on public.matter_reads
  for select to authenticated using (user_id = auth.uid());

revoke insert, update, delete on
  public.advocates, public.advocate_users, public.matters, public.matter_invoices,
  public.matter_entries, public.matter_documents, public.matter_costs, public.matter_reads
from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create trigger advocates_touch_updated_at
  before update on public.advocates
  for each row execute function app.tg_touch_updated_at();

create trigger matters_touch_updated_at
  before update on public.matters
  for each row execute function app.tg_touch_updated_at();

create trigger advocates_audit
  after insert or update or delete on public.advocates
  for each row execute function app.tg_audit();
create trigger advocate_users_audit
  after insert or update or delete on public.advocate_users
  for each row execute function app.tg_audit();
create trigger matters_audit
  after insert or update or delete on public.matters
  for each row execute function app.tg_audit();
create trigger matter_invoices_audit
  after insert or update or delete on public.matter_invoices
  for each row execute function app.tg_audit();
create trigger matter_entries_audit
  after insert or update or delete on public.matter_entries
  for each row execute function app.tg_audit();
create trigger matter_documents_audit
  after insert or update or delete on public.matter_documents
  for each row execute function app.tg_audit();
create trigger matter_costs_audit
  after insert or update or delete on public.matter_costs
  for each row execute function app.tg_audit();
-- matter_reads is not audited: it changes on every open and records no decision.

-- ---------------------------------------------------------------------------
-- Storage: a private bucket, objects keyed '<matter_id>/<document_id>'.
-- No update or delete policy, so users never overwrite or remove a file.
-- Files are served only through the API's download endpoint, which decrypts them.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'matter-documents', 'matter-documents', false, 26214400,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ]
)
on conflict (id) do nothing;

-- Upload: only a key this user registered through legal_add_document and
-- hasn't sent yet, so nothing lands in the bucket the record doesn't know.
create or replace function app.matter_upload_allowed(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matter_documents d
    where d.storage_key = p_key and d.added_by_user = auth.uid() and d.entry_id is null
  );
$$;

-- Read (the download endpoint): sent documents in a matter the caller can see, plus the
-- caller's own pending uploads.
create or replace function app.matter_download_allowed(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matter_documents d
    where d.storage_key = p_key
      and app.can_access_matter(d.matter_id)
      and (d.entry_id is not null or d.added_by_user = auth.uid())
  );
$$;

grant execute on function app.matter_upload_allowed(text) to authenticated;
grant execute on function app.matter_download_allowed(text) to authenticated;

create policy matter_documents_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'matter-documents' and app.matter_upload_allowed(name));

create policy matter_documents_read on storage.objects
  for select to authenticated
  using (bucket_id = 'matter-documents' and app.matter_download_allowed(name));
