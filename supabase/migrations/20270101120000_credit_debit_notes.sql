-- Credit and debit notes (PRD 10). Notes never change `invoices.amount`, which
-- stays what was billed; their net effect is kept in `invoices.notes_net` and
-- every balance is amount + notes_net - payments.

alter table public.invoices add column notes_net numeric(15, 2) not null default 0;

-- Only the note functions below may set it.
create or replace function app.tg_guard_notes_net()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and new.notes_net is distinct from (case when tg_op = 'UPDATE' then old.notes_net else 0 end) then
    raise exception 'notes_net is derived from credit and debit notes' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger invoices_guard_notes_net
  before insert or update on public.invoices
  for each row execute function app.tg_guard_notes_net();

create table public.adjustment_notes (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  invoice_id       uuid not null,
  kind             text not null check (kind in ('credit', 'debit')),
  seq              int not null,
  number           text not null,
  note_date        date not null,
  reason           text not null check (btrim(reason) <> ''),
  lines            jsonb not null,
  supply           text not null check (supply in ('intra', 'inter')),
  taxable          numeric(15, 2) not null check (taxable > 0),
  cgst             numeric(15, 2) not null default 0 check (cgst >= 0),
  sgst             numeric(15, 2) not null default 0 check (sgst >= 0),
  igst             numeric(15, 2) not null default 0 check (igst >= 0),
  total            numeric(15, 2) not null check (total > 0),
  status           text not null default 'draft'
                   check (status in ('draft', 'approved', 'issued', 'sent', 'cancelled')),
  recipient_status text not null default 'pending'
                   check (recipient_status in ('pending', 'accepted', 'rejected')),
  -- A person looked at a rejection and decided the note stands.
  rejection_kept   boolean not null default false,
  books_ref        text,
  booked_at        timestamptz,
  source           text not null default 'app',
  source_ref       text,
  offer_id         uuid unique references public.invoice_discount_offers (id) on delete cascade,
  reverses_id      uuid unique references public.adjustment_notes (id),
  created_by       uuid,
  approved_by      uuid,
  issued_on        date,
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  constraint adjustment_notes_invoice_fk foreign key (invoice_id, org_id)
    references public.invoices (id, org_id) on delete restrict,
  constraint adjustment_notes_sum check (total = taxable + cgst + sgst + igst),
  unique (org_id, kind, seq)
);
create index adjustment_notes_invoice_idx on public.adjustment_notes (invoice_id);
-- So an import can never add the same note twice.
create unique index adjustment_notes_source_idx
  on public.adjustment_notes (org_id, kind, source, source_ref) where source_ref is not null;

-- One gapless series per org and kind. A cancelled note keeps its number.
create table public.note_series (
  org_id uuid not null references public.orgs (id) on delete cascade,
  kind   text not null,
  last   int not null,
  primary key (org_id, kind)
);

alter table public.adjustment_notes enable row level security;
alter table public.note_series enable row level security;
create policy adjustment_notes_select on public.adjustment_notes
  for select to authenticated using (app.is_org_member(org_id));
revoke insert, update, delete, truncate on public.adjustment_notes from anon, authenticated;
revoke all on public.note_series from anon, authenticated;
create trigger adjustment_notes_audit
  after insert or update or delete on public.adjustment_notes
  for each row execute function app.tg_audit();

-- Recomputes an invoice's net notes and closes or reopens it to match. A
-- discount note counts from the moment the discount is applied; others once
-- issued.
create or replace function app.tg_apply_notes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv    public.invoices%rowtype;
  v_net  numeric(15, 2);
  v_paid numeric(15, 2);
  v_owed numeric(15, 2);
begin
  select * into inv from public.invoices where id = new.invoice_id for update;
  select coalesce(sum(case kind when 'debit' then total else -total end), 0) into v_net
    from public.adjustment_notes
   where invoice_id = inv.id and status <> 'cancelled'
     and (status in ('issued', 'sent') or offer_id is not null);
  if v_net = inv.notes_net then
    return new;
  end if;
  select coalesce(sum(amount), 0) into v_paid from public.payments where invoice_id = inv.id;
  v_owed := inv.amount + v_net - v_paid;
  update public.invoices
     set notes_net = v_net,
         status = case
           when v_net < inv.notes_net and v_owed <= 0 and inv.status in ('open', 'partially_paid')
             then 'paid'::public.invoice_status
           when v_net > inv.notes_net and v_owed > 0 and inv.status = 'paid'
             then (case when v_paid > 0 then 'partially_paid' else 'open' end)::public.invoice_status
           else inv.status
         end
   where id = inv.id;
  return new;
end;
$$;
create trigger adjustment_notes_apply
  after insert or update of status, total on public.adjustment_notes
  for each row execute function app.tg_apply_notes();

create or replace function app.next_note_seq(p_org uuid, p_kind text)
returns int
language sql
security definer
set search_path = ''
as $$
  insert into public.note_series as s (org_id, kind, last) values (p_org, p_kind, 1)
  on conflict (org_id, kind) do update set last = s.last + 1
  returning last;
$$;
revoke all on function app.next_note_seq(uuid, text) from public, anon, authenticated;

create or replace function app.note_number(p_kind text, p_seq int)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind when 'credit' then 'CN-' else 'DN-' end
         || lpad(p_seq::text, greatest(4, length(p_seq::text)), '0');
$$;

-- Section 34: a tax credit note must be declared by 30 November after the
-- financial year of the supply.
create or replace function app.credit_note_deadline(p_supplied date)
returns date
language sql
immutable
set search_path = ''
as $$
  select make_date(
    extract(year from p_supplied)::int + case when extract(month from p_supplied) >= 4 then 1 else 0 end,
    11, 30);
$$;

create or replace function app.org_today(p_org uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone timezone)::date from public.orgs where id = p_org;
$$;

-- Drafts a note. Tax is worked out here, never taken from the caller.
create or replace function public.note_create(
  p_invoice  uuid,
  p_kind     text,
  p_date     date,
  p_reason   text,
  p_lines    jsonb,
  p_supply   text,
  p_reverses uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv       public.invoices%rowtype;
  v_line    jsonb;
  v_value   numeric(15, 2);
  v_rate    numeric(4, 2);
  v_tax     numeric(15, 2);
  v_taxable numeric(15, 2) := 0;
  v_cgst    numeric(15, 2) := 0;
  v_sgst    numeric(15, 2) := 0;
  v_igst    numeric(15, 2) := 0;
  v_total   numeric(15, 2);
  v_used    numeric(15, 2);
  v_seq     int;
  v_id      uuid;
begin
  select * into inv from public.invoices where id = p_invoice for update;
  if not found or not app.is_org_member(inv.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if inv.status in ('draft', 'void', 'written_off') or inv.currency <> 'INR' then
    raise exception 'invoice_closed' using errcode = 'P0001';
  end if;
  if p_date < inv.issue_date or p_date > app.org_today(inv.org_id) then
    raise exception 'bad_date' using errcode = 'P0001';
  end if;
  if p_kind not in ('credit', 'debit') or p_supply not in ('intra', 'inter')
     or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 20 then
    raise exception 'bad_note' using errcode = 'P0001';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_value := (v_line ->> 'value')::numeric;
    v_rate := (v_line ->> 'rate')::numeric;
    if v_value is null or v_value <= 0 or v_rate is null or v_rate not in (0, 5, 12, 18, 28, 40)
       or btrim(coalesce(v_line ->> 'description', '')) = '' then
      raise exception 'bad_note' using errcode = 'P0001';
    end if;
    v_tax := round(v_value * v_rate / 100, 2);
    v_taxable := v_taxable + v_value;
    if p_supply = 'intra' then
      v_cgst := v_cgst + round(v_tax / 2, 2);
      v_sgst := v_sgst + round(v_tax / 2, 2);
    else
      v_igst := v_igst + v_tax;
    end if;
  end loop;
  v_total := v_taxable + v_cgst + v_sgst + v_igst;

  if p_kind = 'credit' and p_reverses is null then
    if v_total > v_taxable and p_date > app.credit_note_deadline(inv.issue_date) then
      raise exception 'gst_window_closed' using errcode = 'P0001';
    end if;
    select coalesce(sum(case when kind = 'credit' then total else -total end), 0) into v_used
      from public.adjustment_notes
     where invoice_id = inv.id and status <> 'cancelled'
       and (kind = 'credit' or reverses_id is not null);
    if v_total > inv.amount - v_used then
      raise exception 'over_invoice' using errcode = 'P0001';
    end if;
  end if;

  v_seq := app.next_note_seq(inv.org_id, p_kind);
  insert into public.adjustment_notes (
    org_id, invoice_id, kind, seq, number, note_date, reason, lines, supply,
    taxable, cgst, sgst, igst, total, reverses_id, created_by
  ) values (
    inv.org_id, inv.id, p_kind, v_seq, app.note_number(p_kind, v_seq), p_date, p_reason, p_lines,
    p_supply, v_taxable, v_cgst, v_sgst, v_igst, v_total, p_reverses, auth.uid()
  )
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.note_create(uuid, text, date, text, jsonb, text, uuid) from public, anon;
grant execute on function public.note_create(uuid, text, date, text, jsonb, text, uuid) to authenticated;

-- Every decision about a note after it is drafted. Owners and admins only.
create or replace function public.note_action(p_note uuid, p_action text, p_value text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  n       public.adjustment_notes%rowtype;
  inv     public.invoices%rowtype;
  v_today date;
  v_out   boolean;
begin
  select * into n from public.adjustment_notes where id = p_note for update;
  if not found or not app.is_org_member(n.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not app.has_org_role(n.org_id, array['owner', 'admin']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into inv from public.invoices where id = n.invoice_id;
  v_today := app.org_today(n.org_id);
  v_out := n.status in ('issued', 'sent');

  if p_action = 'approve' and n.status = 'draft' then
    update public.adjustment_notes set status = 'approved', approved_by = auth.uid() where id = n.id;
  elsif p_action = 'issue' and n.status in ('draft', 'approved') then
    if n.kind = 'credit' and n.reverses_id is null and n.total > n.taxable
       and v_today > app.credit_note_deadline(inv.issue_date) then
      raise exception 'gst_window_closed' using errcode = 'P0001';
    end if;
    update public.adjustment_notes
       set status = 'issued', issued_on = v_today, approved_by = coalesce(approved_by, auth.uid())
     where id = n.id;
  elsif p_action = 'cancel' and n.status in ('draft', 'approved') and n.offer_id is null then
    -- Freeing `reverses_id` lets the reversal be drafted again.
    update public.adjustment_notes set status = 'cancelled', reverses_id = null where id = n.id;
  elsif p_action = 'reverse' and v_out then
    if exists (select 1 from public.adjustment_notes where reverses_id = n.id) then
      raise exception 'already_reversed' using errcode = 'P0001';
    end if;
    return public.note_create(
      n.invoice_id, case n.kind when 'credit' then 'debit' else 'credit' end, v_today,
      'Cancels ' || n.number, n.lines, n.supply, n.id);
  elsif p_action in ('pending', 'accepted', 'rejected') and v_out then
    update public.adjustment_notes set recipient_status = p_action, rejection_kept = false
     where id = n.id;
  elsif p_action = 'keep' and v_out and n.recipient_status = 'rejected' then
    update public.adjustment_notes set rejection_kept = true where id = n.id;
  elsif p_action = 'booked' and v_out and btrim(coalesce(p_value, '')) <> ''
        and (n.recipient_status <> 'rejected' or n.rejection_kept) then
    update public.adjustment_notes set books_ref = btrim(p_value), booked_at = now() where id = n.id;
  elsif p_action = 'supply' and n.status = 'draft' and p_value in ('intra', 'inter') then
    update public.adjustment_notes
       set supply = p_value,
           cgst = case p_value when 'intra' then round((cgst + sgst + igst) / 2, 2) else 0 end,
           sgst = case p_value when 'intra'
                    then (cgst + sgst + igst) - round((cgst + sgst + igst) / 2, 2) else 0 end,
           igst = case p_value when 'inter' then cgst + sgst + igst else 0 end
     where id = n.id;
  else
    raise exception 'wrong_state' using errcode = 'P0001';
  end if;
  return n.id;
end;
$$;
revoke all on function public.note_action(uuid, text, text) from public, anon;
grant execute on function public.note_action(uuid, text, text) to authenticated;

-- Discount credit notes become ordinary credit notes in the same series. The
-- number typed in from the books is kept as the books reference.
with old as (
  select c.*, row_number() over (partition by c.org_id order by c.created_at, c.id)::int as seq,
         case when c.note_type = 'gst' then c.gst else 0 end as tax
    from public.credit_notes c
)
insert into public.adjustment_notes (
  org_id, invoice_id, kind, seq, number, note_date, reason, lines, supply,
  taxable, cgst, sgst, igst, total, status, books_ref, booked_at, source, offer_id, issued_on, created_at
)
select org_id, invoice_id, 'credit', seq, app.note_number('credit', seq),
       coalesce(issued_on, created_at::date), 'Early payment discount',
       jsonb_build_array(jsonb_build_object(
         'description', 'Early payment discount', 'value', total - tax,
         'rate', case when tax > 0 then round(tax * 100 / (total - tax)) else 0 end)),
       'intra', total - tax, round(tax / 2, 2), tax - round(tax / 2, 2), 0, total,
       status, number, case when number is not null then now() end, 'discount', offer_id,
       issued_on, created_at
  from old;
insert into public.note_series (org_id, kind, last)
select org_id, kind, max(seq) from public.adjustment_notes group by org_id, kind;
drop table public.credit_notes;

create or replace function public.discount_offer_apply(p_offer uuid, p_allow_late boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o         public.invoice_discount_offers%rowtype;
  inv       public.invoices%rowtype;
  v_policy  public.discount_policies%rowtype;
  v_cutoff  date;
  v_in_time numeric(15, 2);
  v_paid    numeric(15, 2);
  v_total   numeric(15, 2);
  v_value   numeric(15, 2);
  v_type    text;
  v_rate    numeric(4, 2);
  v_note    uuid;
  v_billed  numeric(15, 2);
  v_seq     int;
  v_tax     numeric(15, 2);
begin
  select * into o from public.invoice_discount_offers where id = p_offer for update;
  if not found or not app.is_org_member(o.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_allow_late and not app.has_org_role(o.org_id, array['owner']::public.org_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if o.status = 'taken' or o.closed_reason = 'refused' then
    raise exception 'already_applied' using errcode = 'P0001';
  end if;

  select * into inv from public.invoices where id = o.invoice_id for update;
  if inv.status not in ('open', 'partially_paid') then
    raise exception 'invoice_closed' using errcode = 'P0001';
  end if;

  v_billed := inv.amount + inv.notes_net;
  v_cutoff := least(o.pay_by, coalesce(o.withdrawn_on, o.pay_by));
  select coalesce(sum(amount), 0),
         coalesce(sum(amount) filter (where paid_on <= v_cutoff), 0)
    into v_paid, v_in_time
    from public.payments where invoice_id = inv.id;

  if v_paid < v_billed - o.amount or v_paid >= v_billed then
    raise exception 'not_earned' using errcode = 'P0001';
  end if;
  if not p_allow_late and v_in_time < v_billed - o.amount then
    raise exception 'late' using errcode = 'P0001';
  end if;

  select * into v_policy from public.discount_policies where org_id = o.org_id;
  v_type := coalesce(v_policy.note_type, 'gst');
  v_rate := coalesce(v_policy.gst_rate, 18);
  v_total := least(o.amount, v_billed - v_paid);
  -- The discount includes GST; split it back out for a GST note.
  v_value := case when v_type = 'gst' then round(v_total * 100 / (100 + v_rate), 2) else v_total end;

  v_tax := v_total - v_value;
  v_seq := app.next_note_seq(o.org_id, 'credit');
  insert into public.adjustment_notes (
    org_id, invoice_id, kind, seq, number, note_date, reason, lines, supply,
    taxable, cgst, sgst, total, source, offer_id, created_by
  ) values (
    o.org_id, inv.id, 'credit', v_seq, app.note_number('credit', v_seq), app.org_today(o.org_id),
    'Early payment discount',
    jsonb_build_array(jsonb_build_object('description', 'Early payment discount',
      'value', v_value, 'rate', case when v_tax > 0 then v_rate else 0 end)),
    'intra', v_value, round(v_tax / 2, 2), v_tax - round(v_tax / 2, 2), v_total,
    'discount', o.id, auth.uid()
  )
  returning id into v_note;

  update public.invoice_discount_offers
     set status = 'taken',
         closed_reason = case when v_in_time < v_billed - o.amount then 'allowed_late' end
   where id = o.id;
  update public.invoices set status = 'paid' where id = inv.id;
  return v_note;
end;
$$;

-- Balances elsewhere in SQL: the same definitions as before, counting notes.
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
  (i.amount + i.notes_net - coalesce(p.paid, 0))::numeric(15, 2) as balance,
  greatest(0, current_date - i.due_date) as days_overdue,
  (i.due_date < current_date and i.amount + i.notes_net - coalesce(p.paid, 0) > 0) as is_overdue
from public.invoices i
left join (
  select invoice_id, sum(amount) as paid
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
      and i.amount + i.notes_net > coalesce(
        (select sum(p.amount) from public.payments p where p.invoice_id = i.id), 0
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
    select p.invoice_id, sum(p.amount) as paid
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
    (i.amount + i.notes_net - coalesce(p.paid, 0))::numeric(15, 2),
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
    and i.amount + i.notes_net - coalesce(p.paid, 0) > 0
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
        'amount_outstanding', (i.amount + i.notes_net - coalesce(
          (select sum(p.amount) from public.payments p where p.invoice_id = i.id), 0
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
