-- Payer grades (PRD 06). One settings row per org, one grade row per account per
-- month (that is the history), and hand overrides. The rules live in
-- src/lib/payer-grades/rules.ts; these tables only hold inputs and results.

create table public.payer_grade_settings (
  org_id        uuid primary key references public.orgs (id) on delete cascade,
  max_a         int not null default 10,
  max_b         int not null default 30,
  max_c         int not null default 60,
  effects       jsonb not null,
  -- Off until someone turns it on: it changes what clients are sent.
  apply_effects boolean not null default false,
  updated_at    timestamptz not null default now(),
  constraint payer_grade_settings_bands check (max_a >= 0 and max_a < max_b and max_b < max_c)
);

create table public.account_grades (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.orgs (id) on delete cascade,
  account_id           uuid not null,
  run_month            date not null check (extract(day from run_month) = 1),
  -- `grade` is the one in force; `calculated_grade` is what the month's figures said.
  grade                text not null check (grade in ('A', 'B', 'C', 'D', 'New')),
  calculated_grade     text not null check (calculated_grade in ('A', 'B', 'C', 'D', 'New')),
  weighted_days_late   int not null,
  invoices_counted     int not null,
  broken_promises      int not null,
  oldest_overdue_days  int not null,
  computed_at          timestamptz not null default now(),
  constraint account_grades_account_fk foreign key (account_id, org_id)
    references public.accounts (id, org_id) on delete cascade,
  constraint account_grades_one_per_month unique (account_id, run_month)
);
create index account_grades_org_month_idx on public.account_grades (org_id, run_month);

create table public.account_grade_overrides (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  account_id uuid not null,
  grade      text not null check (grade in ('A', 'B', 'C', 'D')),
  reason     text not null check (char_length(btrim(reason)) between 1 and 200),
  until      date not null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- Removing an override keeps the row, so who set what stays on record.
  removed_at timestamptz,
  constraint account_grade_overrides_account_fk foreign key (account_id, org_id)
    references public.accounts (id, org_id) on delete cascade
);
create unique index account_grade_overrides_one_live
  on public.account_grade_overrides (account_id) where removed_at is null;

alter table public.payer_grade_settings enable row level security;
alter table public.account_grades enable row level security;
alter table public.account_grade_overrides enable row level security;

create policy payer_grade_settings_select on public.payer_grade_settings
  for select to authenticated using (app.is_org_member(org_id));
create policy payer_grade_settings_insert on public.payer_grade_settings
  for insert to authenticated
  with check (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));
create policy payer_grade_settings_update on public.payer_grade_settings
  for update to authenticated
  using (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]))
  with check (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));

-- Written only by the monthly job (service role).
create policy account_grades_select on public.account_grades
  for select to authenticated using (app.is_org_member(org_id));
revoke insert, update, delete, truncate on public.account_grades from anon, authenticated;

create policy account_grade_overrides_select on public.account_grade_overrides
  for select to authenticated using (app.is_org_member(org_id));
create policy account_grade_overrides_insert on public.account_grade_overrides
  for insert to authenticated
  with check (
    app.has_org_role(org_id, array['owner', 'admin']::public.org_role[])
    and created_by = auth.uid()
  );
create policy account_grade_overrides_update on public.account_grade_overrides
  for update to authenticated
  using (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]))
  with check (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));
revoke delete, truncate on public.account_grade_overrides from anon, authenticated;

create trigger account_grade_overrides_audit
  after insert or update or delete on public.account_grade_overrides
  for each row execute function app.tg_audit();

-- Daily, ahead of the 08:00 IST chase plan. It writes a row only where this
-- month has none, so a missed 1st is picked up the next day.
select cron.schedule(
  'payer-grades',
  '10 2 * * *',
  $$select app.cron_post('/api/v1/internal/grades/recalculate', 300000)$$
);
