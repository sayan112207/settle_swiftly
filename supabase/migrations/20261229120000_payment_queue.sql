-- Payment matching queue: payments spec (docs/payments-reconciliation-spec.md),
-- phase 1 (money model) and the manual part of phase 2 (money_events).
--
-- An invoice is settled by cash plus TDS. `payments.amount` stays the cash that
-- arrived; `tds_amount` is entered by a person and never applied automatically.
--
-- Writes to money_events and to queue payments go through the security definer
-- functions below. Members read; owners and admins write.
--
-- Not here (no gateway or bank feed yet): gateway_connections, gateway_events,
-- connection/fee/refund columns, the auto-apply setting.

-- ---------------------------------------------------------------------------
-- money_events
-- ---------------------------------------------------------------------------
create table public.money_events (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  amount_paise    bigint not null check (amount_paise between 1 and 999999999999999),
  applied_paise   bigint not null default 0,
  currency        char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  paid_on         date not null,
  method          text,
  bank_reference  text check (char_length(bank_reference) <= 80),
  payer_note      text check (char_length(payer_note) <= 140),
  hint_account_id uuid,
  status          text not null default 'needs_review' check (status in (
    'pending', 'confident', 'applied', 'needs_review', 'unmatched',
    'on_account', 'dismissed', 'reversed')),
  dismiss_reason  text,
  resolved_by     uuid references auth.users (id) on delete set null,
  resolved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint money_events_applied_within check (applied_paise between 0 and amount_paise),
  constraint money_events_id_org_key unique (id, org_id),
  constraint money_events_account_fk foreign key (hint_account_id, org_id)
    references public.accounts (id, org_id)
);

create index money_events_queue_idx on public.money_events (org_id, status, paid_on desc);
create index money_events_reference_idx on public.money_events (org_id, bank_reference)
  where bank_reference is not null;

alter table public.money_events enable row level security;
create policy money_events_select_member on public.money_events
  for select to authenticated using (app.is_org_member(org_id));
revoke insert, update, delete on table public.money_events from anon, authenticated;

create trigger money_events_touch_updated_at
  before update on public.money_events
  for each row execute function app.tg_touch_updated_at();
create trigger money_events_audit
  after insert or update or delete on public.money_events
  for each row execute function app.tg_audit();

-- ---------------------------------------------------------------------------
-- payments
-- ---------------------------------------------------------------------------
alter table public.payments
  add column tds_amount numeric(15, 2) not null default 0 check (tds_amount >= 0),
  add column money_event_id uuid,
  add constraint payments_money_event_fk foreign key (money_event_id, org_id)
    references public.money_events (id, org_id),
  add constraint payments_event_invoice_uniq unique (money_event_id, invoice_id);

alter table public.payments drop constraint if exists payments_amount_check;
alter table public.payments add constraint payments_amount_check
  check (amount >= 0 and amount + tds_amount > 0);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------
create or replace function app.require_money_role(p_org uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_org_role(p_org, array['owner', 'admin']::public.org_role[]) then
    raise exception 'payment_forbidden';
  end if;
end;
$$;

-- The event, locked, so two people can't resolve it at once.
create or replace function app.lock_money_event(p_org uuid, p_event uuid)
returns public.money_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.money_events;
begin
  perform app.require_money_role(p_org);
  select * into v from public.money_events e
   where e.id = p_event and e.org_id = p_org for update;
  if v.id is null then
    raise exception 'payment_not_found';
  end if;
  return v;
end;
$$;

create or replace function public.payment_record(
  p_org uuid, p_account uuid, p_amount_paise bigint, p_received_on date, p_reference text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.require_money_role(p_org);
  if not exists (select 1 from public.accounts a where a.id = p_account and a.org_id = p_org) then
    raise exception 'payment_account_not_found';
  end if;
  insert into public.money_events (org_id, hint_account_id, amount_paise, paid_on, method, bank_reference)
  values (p_org, p_account, p_amount_paise, p_received_on, 'Added by hand',
          nullif(btrim(p_reference), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- All or nothing: any rejected row leaves every invoice as it was.
create or replace function public.payment_apply_event(
  p_org uuid, p_event uuid, p_account uuid, p_allocations jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event   public.money_events;
  v_row     record;
  v_invoice public.invoices;
  v_paid    numeric(15, 2);
  v_cash    bigint := 0;
  v_status  text;
begin
  v_event := app.lock_money_event(p_org, p_event);
  if v_event.status in ('applied', 'dismissed') then
    raise exception 'payment_already_resolved';
  end if;
  if v_event.hint_account_id is not null and v_event.hint_account_id <> p_account then
    raise exception 'payment_account_mismatch';
  end if;
  if jsonb_typeof(p_allocations) is distinct from 'array'
     or jsonb_array_length(p_allocations) not between 1 and 20 then
    raise exception 'payment_invalid_allocation';
  end if;
  if (select count(*) <> count(distinct x.invoice_id)
        from jsonb_to_recordset(p_allocations) as x(invoice_id uuid)) then
    raise exception 'payment_invalid_allocation';
  end if;

  -- Ascending id order, so two events touching the same invoices can't deadlock.
  for v_row in
    select * from jsonb_to_recordset(p_allocations)
      as x(invoice_id uuid, amount_paise bigint, tds_paise bigint)
     order by invoice_id
  loop
    if v_row.invoice_id is null or v_row.amount_paise is null or v_row.tds_paise is null
       or v_row.amount_paise <= 0 or v_row.tds_paise < 0
       or v_row.amount_paise > v_event.amount_paise or v_row.tds_paise > 999999999999999 then
      raise exception 'payment_invalid_allocation';
    end if;

    select * into v_invoice from public.invoices i
     where i.id = v_row.invoice_id and i.org_id = p_org and i.account_id = p_account
       and i.currency = v_event.currency and i.status not in ('void', 'draft', 'written_off')
     for update;
    if v_invoice.id is null then
      raise exception 'payment_invoice_not_open';
    end if;
    if exists (select 1 from public.payments p
                where p.money_event_id = p_event and p.invoice_id = v_invoice.id) then
      raise exception 'payment_already_on_invoice';
    end if;

    select coalesce(sum(p.amount + p.tds_amount), 0) into v_paid
      from public.payments p where p.invoice_id = v_invoice.id;
    if v_row.amount_paise + v_row.tds_paise > (v_invoice.amount - v_paid) * 100 then
      raise exception 'payment_over_outstanding';
    end if;
    v_cash := v_cash + v_row.amount_paise;
    if v_cash > v_event.amount_paise - v_event.applied_paise then
      raise exception 'payment_over_applied';
    end if;

    -- source stays 'manual', so the books' queue functions accept the row.
    insert into public.payments (
      org_id, invoice_id, amount, tds_amount, currency, paid_on, method, reference, money_event_id
    )
    values (
      p_org, v_invoice.id, v_row.amount_paise / 100.0, v_row.tds_paise / 100.0,
      v_event.currency, v_event.paid_on, v_event.method, v_event.bank_reference, p_event
    );
  end loop;

  v_status := case when v_event.applied_paise + v_cash = v_event.amount_paise
                   then 'applied' else 'needs_review' end;
  update public.money_events e
     set applied_paise = e.applied_paise + v_cash, status = v_status,
         hint_account_id = p_account, resolved_by = auth.uid(), resolved_at = now()
   where e.id = p_event;
  return v_status;
end;
$$;

-- Removes this event's payments. A receipt that has reached (or may have
-- reached) the books needs an explicit acknowledgement; one still waiting to be
-- sent is cancelled, so it never goes out.
create or replace function public.payment_reverse(
  p_org uuid, p_event uuid, p_books_acknowledged boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.money_events;
  v_ids   uuid[];
  v_in_books boolean;
begin
  v_event := app.lock_money_event(p_org, p_event);
  if v_event.applied_paise = 0 then
    raise exception 'payment_already_resolved';
  end if;
  select coalesce(array_agg(p.id), '{}') into v_ids
    from public.payments p where p.money_event_id = p_event;

  -- Lock the writes first: a sync pass claiming one has to wait for us.
  perform 1 from public.tally_writes w where w.payment_id = any (v_ids) for update;
  perform 1 from public.zoho_writes w where w.payment_id = any (v_ids) for update;
  perform 1 from public.quickbooks_writes w where w.payment_id = any (v_ids) for update;

  v_in_books :=
    exists (select 1 from public.tally_writes w
             where w.payment_id = any (v_ids) and w.status in ('sent', 'unknown', 'confirmed'))
    or exists (select 1 from public.zoho_writes w
                where w.payment_id = any (v_ids) and w.status in ('unknown', 'confirmed'))
    or exists (select 1 from public.quickbooks_writes w
                where w.payment_id = any (v_ids) and w.status in ('unknown', 'confirmed'));
  if v_in_books and not coalesce(p_books_acknowledged, false) then
    raise exception 'posted_to_books';
  end if;

  -- Tally's write rows outlive the payment (on delete set null), so a pending
  -- one must be cancelled here. Zoho's and QuickBooks' go with the payment.
  update public.tally_writes w
     set status = 'cancelled', last_error = 'The payment was reversed.'
   where w.payment_id = any (v_ids) and w.status in ('awaiting_approval', 'queued');

  delete from public.payments p where p.id = any (v_ids);
  update public.money_events e
     set applied_paise = 0, status = 'reversed', resolved_by = auth.uid(), resolved_at = now()
   where e.id = p_event;
end;
$$;

create or replace function public.payment_dismiss(p_org uuid, p_event uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.money_events;
begin
  v_event := app.lock_money_event(p_org, p_event);
  if v_event.status in ('applied', 'dismissed') or v_event.applied_paise > 0 then
    raise exception 'payment_already_resolved';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'payment_reason_required';
  end if;
  update public.money_events e
     set status = 'dismissed', dismiss_reason = btrim(p_reason),
         resolved_by = auth.uid(), resolved_at = now()
   where e.id = p_event;
end;
$$;

-- "Keep on account": recorded and shown, never netted against an invoice.
create or replace function public.payment_keep_on_account(p_org uuid, p_event uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.money_events;
begin
  v_event := app.lock_money_event(p_org, p_event);
  if v_event.status in ('applied', 'dismissed', 'on_account') then
    raise exception 'payment_already_resolved';
  end if;
  if v_event.hint_account_id is null then
    raise exception 'payment_account_not_found';
  end if;
  update public.money_events e
     set status = 'on_account', resolved_by = auth.uid(), resolved_at = now()
   where e.id = p_event;
end;
$$;

revoke execute on function app.require_money_role(uuid) from public, anon, authenticated;
revoke execute on function app.lock_money_event(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.payment_record(uuid, uuid, bigint, date, text) from public, anon;
revoke execute on function public.payment_apply_event(uuid, uuid, uuid, jsonb) from public, anon;
revoke execute on function public.payment_reverse(uuid, uuid, boolean) from public, anon;
revoke execute on function public.payment_dismiss(uuid, uuid, text) from public, anon;
revoke execute on function public.payment_keep_on_account(uuid, uuid) from public, anon;
grant execute on function public.payment_record(uuid, uuid, bigint, date, text) to authenticated;
grant execute on function public.payment_apply_event(uuid, uuid, uuid, jsonb) to authenticated;
grant execute on function public.payment_reverse(uuid, uuid, boolean) to authenticated;
grant execute on function public.payment_dismiss(uuid, uuid, text) to authenticated;
grant execute on function public.payment_keep_on_account(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Every place in SQL that works out what is still owed now counts TDS. Each
-- definition below is copied from the latest migration with only the sum
-- changed.
-- ---------------------------------------------------------------------------


create or replace view public.v_invoice_aging with (security_invoker = true) as
select
  i.id         as invoice_id,
  i.org_id,
  i.account_id,
  i.invoice_number,
  i.currency,
  i.status,
  i.issue_date,
  i.due_date,
  i.amount,
  coalesce(p.paid, 0)::numeric(15, 2) as amount_paid,
  (i.amount - coalesce(p.paid, 0))::numeric(15, 2) as balance,
  greatest(0, current_date - i.due_date) as days_overdue,
  (i.due_date < current_date and i.amount - coalesce(p.paid, 0) > 0) as is_overdue
from public.invoices i
left join (
  select invoice_id, sum(amount + tds_amount) as paid
  from public.payments
  group by invoice_id
) p on p.invoice_id = i.id
where i.status not in ('void', 'draft', 'written_off');

create or replace function public.reconcile_broken_promises(p_org uuid)
returns int
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_today date;
  v_count int;
begin
  select (now() at time zone o.timezone)::date into v_today
  from public.orgs o
  where o.id = p_org;

  if v_today is null then
    return 0;
  end if;

  with candidates as (
    select
      i.id,
      least(i.promised_date, i.promised_at + 45) + 1 as broken_on
    from public.invoices i
    where i.org_id = p_org
      and i.promised_date is not null
      and i.status not in ('draft', 'void', 'paid', 'written_off')
      and i.promised_date >= i.promised_at
      and i.amount > coalesce(
        (select sum(p.amount + p.tds_amount) from public.payments p where p.invoice_id = i.id), 0
      )
  )
  update public.invoices i
  set promise_broken_count   = i.promise_broken_count + 1,
      last_promise_broken_at = c.broken_on
  from candidates c
  where i.id = c.id
    and c.broken_on <= v_today
    and (i.last_promise_broken_at is null or i.last_promise_broken_at < c.broken_on);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function app.legal_eligible_rows(p_org uuid)
returns table (
  invoice_id         uuid,
  invoice_number     text,
  account_id         uuid,
  account_name       text,
  amount_outstanding numeric(15, 2),
  days_overdue       int,
  follow_ups         int,
  last_contact_on    date,
  disputed           boolean,
  open_matter_id     uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  with org as (
    select o.timezone, (now() at time zone o.timezone)::date as today
    from public.orgs o where o.id = p_org
  ),
  paid as (
    select p.invoice_id, sum(p.amount + p.tds_amount) as paid
    from public.payments p where p.org_id = p_org group by p.invoice_id
  ),
  sent as (
    select r.invoice_id, count(*)::int as n, max(r.sent_at) as last_sent
    from public.reminders r
    where r.org_id = p_org and r.status = 'sent'
    group by r.invoice_id
  ),
  open_matter as (
    select distinct on (m.account_id) m.account_id, m.id
    from public.matters m
    where m.org_id = p_org and m.stage not in ('recovered', 'closed')
    order by m.account_id, m.created_at
  )
  select
    i.id,
    i.invoice_number,
    i.account_id,
    a.name,
    (i.amount - coalesce(p.paid, 0))::numeric(15, 2),
    (org.today - i.due_date)::int,
    coalesce(s.n, 0),
    (s.last_sent at time zone org.timezone)::date,
    i.disputed_at is not null,
    om.id
  from public.invoices i
  cross join org
  join public.accounts a on a.id = i.account_id
  left join paid p on p.invoice_id = i.id
  left join sent s on s.invoice_id = i.id
  left join open_matter om on om.account_id = i.account_id
  where i.org_id = p_org
    -- shortcut: INR only, because notice fees and the statutory routes are
    -- Indian; widen when matters carry a currency.
    and i.currency = 'INR'
    and i.status in ('open', 'partially_paid')
    and a.archived_at is null
    and i.amount - coalesce(p.paid, 0) > 0
    and org.today - i.due_date >= 90
    and coalesce(s.n, 0) >= 4
  order by (org.today - i.due_date) desc, i.invoice_number;
$$;

create or replace function public.legal_matter(p_viewer text, p_matter uuid, p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v   public.matters;
  v_r jsonb;
begin
  if p_viewer = 'advocate' and app.current_advocate_id() is null then
    raise exception 'not_an_advocate';
  end if;
  v := app.matter_for(p_viewer, p_matter, p_org);

  -- Built before the read is recorded, so the response still says what was new.
  v_r := app.matter_summary_json(v) || jsonb_build_object(
    'viewer', p_viewer,
    'opened_on', v.opened_on,
    'demand_period_days', v.demand_period_days,
    'advocate_accepted', v.advocate_accepted,
    'closed_on', v.closed_on,
    'linked_invoices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_id', i.id,
        'invoice_number', i.invoice_number,
        'amount_outstanding', (i.amount - coalesce(
          (select sum(p.amount + p.tds_amount) from public.payments p where p.invoice_id = i.id), 0
        ))::numeric(15, 2)::text,
        'days_overdue', greatest(0, (now() at time zone o.timezone)::date - i.due_date)
      ) order by i.invoice_number)
      from public.matter_invoices mi
      join public.invoices i on i.id = mi.invoice_id
      join public.orgs o on o.id = i.org_id
      where mi.matter_id = v.id
    ), '[]'::jsonb),
    'costs', coalesce((
      select jsonb_agg(
        jsonb_build_object('label', c.label, 'amount', c.amount::text, 'paid_on', c.paid_on)
        order by c.position
      )
      from public.matter_costs c where c.matter_id = v.id
    ), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(app.matter_document_json(d) order by d.added_at)
      from public.matter_documents d
      where d.matter_id = v.id and d.entry_id is not null and v.chat_deleted_at is null
    ), '[]'::jsonb),
    -- Once a purge has claimed the chat, only events are shown, even while
    -- the rows are still being removed.
    'thread', coalesce((
      select jsonb_agg(app.matter_entry_json(e) order by e.at, e.seq)
      from public.matter_entries e
      where e.matter_id = v.id and (e.type = 'event' or v.chat_deleted_at is null)
    ), '[]'::jsonb),
    -- Facts for the advocate's brief. The business never gets these.
    'brief_facts', case when p_viewer = 'advocate' then (
      select jsonb_build_object(
        'follow_ups', (
          select count(*) from public.reminders r
          join public.matter_invoices mi on mi.invoice_id = r.invoice_id
          where mi.matter_id = v.id and r.status = 'sent'
        ),
        'last_contact_on', (
          select (max(r.sent_at) at time zone o.timezone)::date from public.reminders r
          join public.matter_invoices mi on mi.invoice_id = r.invoice_id
          where mi.matter_id = v.id and r.status = 'sent'
        ),
        'udyam_registered', o.udyam_registered,
        'enterprise_size', o.enterprise_size,
        'is_trader', o.is_trader
      )
      from public.orgs o where o.id = v.org_id
    ) end
  );

  if p_viewer = 'advocate' then
    -- Read up to the newest entry this response shows, not up to now: a
    -- message that commits while this runs isn't in the response, so it
    -- stays unread.
    insert into public.matter_reads (matter_id, user_id, last_read_at)
    values (
      v.id, auth.uid(),
      coalesce(
        (select max((x->>'at')::timestamptz) from jsonb_array_elements(v_r->'thread') x),
        '-infinity'::timestamptz
      )
    )
    on conflict (matter_id, user_id) do update
      set last_read_at = greatest(public.matter_reads.last_read_at, excluded.last_read_at);
  end if;

  return v_r;
end;
$$;
