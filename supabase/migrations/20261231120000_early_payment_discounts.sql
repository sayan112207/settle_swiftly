-- Early payment discounts (PRD 08). One standing offer per org, one offer per
-- eligible invoice, and the credit note drafted when a client earns it. The
-- rules live in src/lib/early-discount/rules.ts.

create table public.discount_policies (
  org_id     uuid primary key references public.orgs (id) on delete cascade,
  -- Off until someone turns it on: it gives money away and changes emails.
  enabled    boolean not null default false,
  percent    numeric(4, 2) not null default 2 check (percent > 0 and percent <= 20),
  days       int not null default 10 check (days between 1 and 90),
  grades     text[] not null default '{A,B}'
             check (cardinality(grades) > 0 and grades <@ array['A', 'B', 'C', 'D', 'New']),
  minimum    numeric(15, 2) not null default 25000 check (minimum >= 0),
  grace_days int not null default 1 check (grace_days between 0 and 5),
  note_type  text not null default 'gst' check (note_type in ('gst', 'commercial')),
  gst_rate   numeric(4, 2) not null default 18 check (gst_rate >= 0 and gst_rate <= 40),
  remind     boolean not null default true,
  updated_at timestamptz not null default now()
);

create table public.invoice_discount_offers (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  invoice_id    uuid not null,
  percent       numeric(4, 2) not null check (percent > 0 and percent <= 20),
  -- Rupees off, fixed when the offer is made: later setting changes don't move it.
  amount        numeric(15, 2) not null check (amount > 0),
  ends_on       date not null,
  -- `ends_on` plus the bank grace; a payment dated on or before this counts.
  pay_by        date not null,
  status        text not null default 'open'
                check (status in ('open', 'taken', 'lapsed', 'withdrawn')),
  closed_reason text,
  sent_at       timestamptz,
  nudged_at     timestamptz,
  withdrawn_on  date,
  created_at    timestamptz not null default now(),
  constraint invoice_discount_offers_invoice_fk foreign key (invoice_id, org_id)
    references public.invoices (id, org_id) on delete cascade,
  constraint invoice_discount_offers_window check (pay_by >= ends_on)
);
create unique index invoice_discount_offers_one_open
  on public.invoice_discount_offers (invoice_id) where status = 'open';
create index invoice_discount_offers_org_idx
  on public.invoice_discount_offers (org_id, status);

create table public.credit_notes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  invoice_id uuid not null,
  offer_id   uuid not null unique
             references public.invoice_discount_offers (id) on delete cascade,
  note_type  text not null check (note_type in ('gst', 'commercial')),
  value      numeric(15, 2) not null check (value > 0),
  gst        numeric(15, 2) not null check (gst >= 0),
  total      numeric(15, 2) not null check (total > 0),
  status     text not null default 'draft' check (status in ('draft', 'issued')),
  -- The number from the org's own books, typed in when the note is issued.
  number     text,
  issued_on  date,
  created_at timestamptz not null default now(),
  constraint credit_notes_invoice_fk foreign key (invoice_id, org_id)
    references public.invoices (id, org_id) on delete restrict,
  constraint credit_notes_sum check (total = value + gst)
);
create index credit_notes_org_idx on public.credit_notes (org_id);
create index credit_notes_invoice_idx on public.credit_notes (invoice_id);

alter table public.discount_policies enable row level security;
alter table public.invoice_discount_offers enable row level security;
alter table public.credit_notes enable row level security;

create policy discount_policies_select on public.discount_policies
  for select to authenticated using (app.is_org_member(org_id));
create policy discount_policies_insert on public.discount_policies
  for insert to authenticated
  with check (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));
create policy discount_policies_update on public.discount_policies
  for update to authenticated
  using (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]))
  with check (app.has_org_role(org_id, array['owner', 'admin']::public.org_role[]));

-- Members read; the server and `discount_offer_apply` write.
create policy invoice_discount_offers_select on public.invoice_discount_offers
  for select to authenticated using (app.is_org_member(org_id));
revoke insert, update, delete, truncate on public.invoice_discount_offers
  from anon, authenticated;
create policy credit_notes_select on public.credit_notes
  for select to authenticated using (app.is_org_member(org_id));
revoke insert, update, delete, truncate on public.credit_notes from anon, authenticated;

create trigger discount_policies_audit
  after insert or update or delete on public.discount_policies
  for each row execute function app.tg_audit();
create trigger invoice_discount_offers_audit
  after insert or update or delete on public.invoice_discount_offers
  for each row execute function app.tg_audit();
create trigger credit_notes_audit
  after insert or update or delete on public.credit_notes
  for each row execute function app.tg_audit();

-- Gives the discount: drafts the credit note, closes the offer and marks the
-- invoice paid, all or nothing. `p_allow_late` is the owner overruling the date.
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

  v_cutoff := least(o.pay_by, coalesce(o.withdrawn_on, o.pay_by));
  select coalesce(sum(amount), 0),
         coalesce(sum(amount) filter (where paid_on <= v_cutoff), 0)
    into v_paid, v_in_time
    from public.payments where invoice_id = inv.id;

  if v_paid < inv.amount - o.amount or v_paid >= inv.amount then
    raise exception 'not_earned' using errcode = 'P0001';
  end if;
  if not p_allow_late and v_in_time < inv.amount - o.amount then
    raise exception 'late' using errcode = 'P0001';
  end if;

  select * into v_policy from public.discount_policies where org_id = o.org_id;
  v_type := coalesce(v_policy.note_type, 'gst');
  v_rate := coalesce(v_policy.gst_rate, 18);
  v_total := least(o.amount, inv.amount - v_paid);
  -- The discount includes GST; split it back out for a GST note.
  v_value := case when v_type = 'gst' then round(v_total * 100 / (100 + v_rate), 2) else v_total end;

  insert into public.credit_notes (org_id, invoice_id, offer_id, note_type, value, gst, total)
  values (o.org_id, inv.id, o.id, v_type, v_value, v_total - v_value, v_total)
  returning id into v_note;

  update public.invoice_discount_offers
     set status = 'taken',
         closed_reason = case when v_in_time < inv.amount - o.amount then 'allowed_late' end
   where id = o.id;
  update public.invoices set status = 'paid' where id = inv.id;
  return v_note;
end;
$$;
revoke all on function public.discount_offer_apply(uuid, boolean) from public, anon;
grant execute on function public.discount_offer_apply(uuid, boolean) to authenticated;

-- 07:30 IST, before the 08:00 chase plan, so reminders see today's offers.
select cron.schedule(
  'early-discounts',
  '0 2 * * *',
  $$select app.cron_post('/api/v1/internal/discounts/run', 300000)$$
);
