-- Legal escalation RPCs. Contract: docs/legal-contract.md.
--
-- Reads return raw facts as jsonb; the API (legal-api.server.ts) composes the
-- sentences a person reads — lock reasons, next steps, event labels — so the
-- copy lives in one place with the rest of the product's voice.
--
-- Errors are raised as P0001 with a code as the message; api.server.ts maps
-- them to HTTP statuses and copy.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The matter for this viewer, or `matter_not_found`. A matter the caller may
-- not see is reported the same as one that does not exist, so ids can't be
-- probed (contract §3). Business callers are pinned to the org they are using.
create or replace function app.matter_for(p_viewer text, p_matter uuid, p_org uuid)
returns public.matters
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.matters;
begin
  select * into v from public.matters m where m.id = p_matter;
  if v.id is null
     or p_viewer is null
     or p_viewer not in ('business', 'advocate')
     or (p_viewer = 'business' and (v.org_id is distinct from p_org or not app.is_org_member(v.org_id)))
     or (p_viewer = 'advocate' and v.advocate_id is distinct from app.current_advocate_id()) then
    raise exception 'matter_not_found';
  end if;
  return v;
end;
$$;

-- The caller's name on this side of the record.
create or replace function app.matter_author_name(p_viewer text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case p_viewer
    when 'advocate' then (
      select a.name from public.advocates a where a.id = app.current_advocate_id()
    )
    else coalesce(
      (select nullif(btrim(p.display_name), '') from public.profiles p where p.id = auth.uid()),
      (select p.email from public.profiles p where p.id = auth.uid()),
      'Business'
    )
  end;
$$;

-- ---------------------------------------------------------------------------
-- Eligibility (contract §5.1)
--
-- Unpaid INR invoices on live accounts, at least 90 days past due in the
-- org's time zone, with at least four sent reminders. Disputed invoices and
-- accounts with an open matter come back too, flagged, so the screen can show
-- them locked.
-- ---------------------------------------------------------------------------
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

-- `GET /api/v1/legal/eligible`, raw.
create or replace function public.legal_eligible(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.is_org_member(p_org) then
    raise exception 'legal_forbidden';
  end if;

  return jsonb_build_object(
    'seller', (
      select jsonb_build_object(
        'udyam_registered', o.udyam_registered,
        'enterprise_size', o.enterprise_size,
        'is_trader', o.is_trader
      )
      from public.orgs o where o.id = p_org
    ),
    'open_matter_count', (
      select count(*) from public.matters m
      where m.org_id = p_org and m.stage not in ('recovered', 'closed')
    ),
    'items', coalesce(
      -- Money as text: through jsonb a numeric becomes a JSON number, and a
      -- float is what loses paise.
      (select jsonb_agg(
         to_jsonb(e) || jsonb_build_object('amount_outstanding', e.amount_outstanding::text)
       ) from app.legal_eligible_rows(p_org) e),
      '[]'::jsonb
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- `POST /api/v1/legal/matters` (contract §5.3). One matter per customer
-- account in the selection. Eligibility and locks are re-checked here with the
-- accounts locked, so two escalations can't both open the same account.
-- Returns the new matter ids. Nothing reaches the customer: the advocate
-- reviews and issues the notice.
-- ---------------------------------------------------------------------------
create or replace function public.legal_create_matters(
  p_org         uuid,
  p_invoice_ids uuid[],
  p_advocate    uuid,
  p_route       text,
  p_demand_text text
)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user     uuid := auth.uid();
  v_advocate public.advocates;
  v_today    date;
  v_wanted   uuid[];
  v_ok       uuid[];
  v_ids      uuid[] := '{}';
  v_matter   uuid;
  r          record;
begin
  if v_user is null or not app.is_org_member(p_org) then
    raise exception 'legal_forbidden';
  end if;
  -- Only the advocate notice is self-serve; the statutory routes have no flow yet.
  if p_route is distinct from 'advocate_notice' then
    raise exception 'route_unavailable';
  end if;
  if char_length(btrim(coalesce(p_demand_text, ''))) not between 20 and 4000 then
    raise exception 'demand_text_invalid';
  end if;

  select array_agg(distinct x) into v_wanted from unnest(p_invoice_ids) x where x is not null;
  if coalesce(cardinality(v_wanted), 0) = 0 then
    raise exception 'invoice_not_eligible';
  end if;

  select * into v_advocate from public.advocates a where a.id = p_advocate and a.active;
  if v_advocate.id is null then
    raise exception 'advocate_unavailable';
  end if;

  perform 1 from public.accounts a
  where a.org_id = p_org
    and a.id in (
      select i.account_id from public.invoices i where i.id = any (v_wanted) and i.org_id = p_org
    )
  order by a.id
  for update;

  select array_agg(e.invoice_id) into v_ok
  from app.legal_eligible_rows(p_org) e
  where e.invoice_id = any (v_wanted) and not e.disputed and e.open_matter_id is null;

  if coalesce(cardinality(v_ok), 0) <> cardinality(v_wanted) then
    raise exception 'invoice_not_eligible';
  end if;

  select (now() at time zone o.timezone)::date into v_today from public.orgs o where o.id = p_org;

  for r in
    select e.account_id, sum(e.amount_outstanding) as amount, array_agg(e.invoice_id) as invoice_ids
    from app.legal_eligible_rows(p_org) e
    where e.invoice_id = any (v_ok)
    group by e.account_id
    order by min(e.account_name)
  loop
    insert into public.matters (
      org_id, account_id, advocate_id, route, demand_text, demand_period_days,
      claim_amount, opened_by, opened_on
    )
    values (
      p_org, r.account_id, v_advocate.id, 'advocate_notice', btrim(p_demand_text), 15,
      r.amount, v_user, v_today
    )
    returning id into v_matter;

    insert into public.matter_invoices (matter_id, invoice_id, org_id)
    select v_matter, x, p_org from unnest(r.invoice_ids) x;

    -- The advocate bills the business directly; the platform's matter fee is
    -- a separate line (contract §5.4).
    insert into public.matter_costs (matter_id, org_id, position, label, amount)
    values
      (v_matter, p_org, 1, 'Advocate fee', v_advocate.notice_fee),
      (v_matter, p_org, 2, 'Settle Swiftly matter fee', 999.00);

    insert into public.matter_entries (
      matter_id, org_id, type, author_role, author_user_id, author_name, event_kind
    )
    values (
      v_matter, p_org, 'event', 'business', v_user, app.matter_author_name('business'), 'opened'
    );

    v_ids := v_ids || v_matter;
  end loop;

  return v_ids;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read shapes
-- ---------------------------------------------------------------------------
create or replace function app.matter_summary_json(p_matter public.matters)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'matter_id', p_matter.id,
    'account_id', p_matter.account_id,
    'account_name', (select a.name from public.accounts a where a.id = p_matter.account_id),
    'client_name', (select o.name from public.orgs o where o.id = p_matter.org_id),
    'invoice_numbers', coalesce((
      select jsonb_agg(i.invoice_number order by i.invoice_number)
      from public.matter_invoices mi join public.invoices i on i.id = mi.invoice_id
      where mi.matter_id = p_matter.id
    ), '[]'::jsonb),
    'amount', p_matter.claim_amount::text,
    'route', p_matter.route,
    'advocate', (
      select jsonb_build_object(
        'advocate_id', a.id, 'name', a.name, 'enrolment_number', a.enrolment_number
      )
      from public.advocates a where a.id = p_matter.advocate_id
    ),
    'stage', p_matter.stage,
    'last_update_at', greatest(
      p_matter.updated_at,
      (select max(e.at) from public.matter_entries e where e.matter_id = p_matter.id)
    ),
    'next_deadline_on', p_matter.next_deadline_on,
    -- Advocate view only: a business message since this login last opened it.
    'unread', (
      app.current_advocate_id() is not distinct from p_matter.advocate_id
      and exists (
        select 1 from public.matter_entries e
        where e.matter_id = p_matter.id
          and e.type = 'message'
          and e.author_role = 'business'
          and e.at > coalesce(
            (select r.last_read_at from public.matter_reads r
             where r.matter_id = p_matter.id and r.user_id = auth.uid()),
            '-infinity'::timestamptz
          )
      )
    )
  );
$$;

create or replace function app.matter_document_json(d public.matter_documents)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'document_id', d.id,
    'name', d.name,
    'size_bytes', d.size_bytes,
    'added_by', d.added_by,
    'added_at', d.added_at
  );
$$;

create or replace function app.matter_entry_json(e public.matter_entries)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'entry_id', e.id,
    'type', e.type,
    'author_role', e.author_role,
    'author_name', e.author_name,
    'at', e.at,
    -- A withdrawn message keeps its place in the record but not its words.
    'body', case when e.withdrawn_at is null then e.body else '' end,
    'withdrawn_at', e.withdrawn_at,
    'event_kind', e.event_kind,
    'event_stage', e.event_stage,
    'event_date', e.event_date,
    'attachments', coalesce((
      select jsonb_agg(app.matter_document_json(d) order by d.added_at)
      from public.matter_documents d where d.entry_id = e.id
    ), '[]'::jsonb)
  );
$$;

-- `GET /api/v1/legal/matters` and `GET /api/v1/advocate/matters`, raw.
create or replace function public.legal_matters(p_viewer text, p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'legal_forbidden';
  end if;
  if p_viewer = 'business' then
    if not app.is_org_member(p_org) then
      raise exception 'legal_forbidden';
    end if;
    return coalesce((
      select jsonb_agg(app.matter_summary_json(m) order by m.updated_at desc)
      from public.matters m where m.org_id = p_org
    ), '[]'::jsonb);
  elsif p_viewer = 'advocate' then
    if app.current_advocate_id() is null then
      raise exception 'not_an_advocate';
    end if;
    return coalesce((
      select jsonb_agg(app.matter_summary_json(m) order by m.updated_at desc)
      from public.matters m where m.advocate_id = app.current_advocate_id()
    ), '[]'::jsonb);
  end if;
  raise exception 'legal_forbidden';
end;
$$;

-- `GET .../matters/{id}`, raw. An advocate read marks the matter read.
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
      from public.matter_documents d where d.matter_id = v.id and d.entry_id is not null
    ), '[]'::jsonb),
    'thread', coalesce((
      select jsonb_agg(app.matter_entry_json(e) order by e.at, e.seq)
      from public.matter_entries e where e.matter_id = v.id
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
    insert into public.matter_reads (matter_id, user_id, last_read_at)
    -- clock_timestamp: entries are stamped with it too, so a read covers
    -- everything written before it, even within one transaction.
    values (v.id, auth.uid(), clock_timestamp())
    on conflict (matter_id, user_id) do update set last_read_at = excluded.last_read_at;
  end if;

  return v_r;
end;
$$;

-- ---------------------------------------------------------------------------
-- Writes on an open matter
-- ---------------------------------------------------------------------------

-- Registers an upload before its bytes go to storage; the storage insert
-- policy accepts only a key registered here by the same user. Returns the
-- document with its storage_key.
create or replace function public.legal_add_document(
  p_viewer text,
  p_matter uuid,
  p_org    uuid,
  p_name   text,
  p_size   bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v    public.matters;
  v_d  public.matter_documents;
  v_id uuid := gen_random_uuid();
begin
  v := app.matter_for(p_viewer, p_matter, p_org);
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;

  insert into public.matter_documents (
    id, matter_id, org_id, name, size_bytes, storage_key, added_by, added_by_user
  )
  values (
    v_id, v.id, v.org_id, btrim(p_name), p_size, v.id::text || '/' || v_id::text, p_viewer, auth.uid()
  )
  returning * into v_d;

  return app.matter_document_json(v_d) || jsonb_build_object('storage_key', v_d.storage_key);
end;
$$;

create or replace function public.legal_post_message(
  p_viewer         text,
  p_matter         uuid,
  p_org            uuid,
  p_body           text,
  p_attachment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       public.matters;
  v_body  text := btrim(coalesce(p_body, ''));
  v_ids   uuid[];
  v_entry public.matter_entries;
  v_found int;
begin
  v := app.matter_for(p_viewer, p_matter, p_org);
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_ids
  from unnest(coalesce(p_attachment_ids, '{}')) x where x is not null;
  if cardinality(v_ids) > 10 then
    raise exception 'too_many_attachments';
  end if;
  if v_body = '' and cardinality(v_ids) = 0 then
    raise exception 'message_empty';
  end if;
  if char_length(v_body) > 5000 then
    raise exception 'message_too_long';
  end if;

  -- Each attachment: this matter, this side, this user's own upload, not yet sent.
  perform 1 from public.matter_documents d where d.id = any (v_ids) for update;
  select count(*) into v_found
  from public.matter_documents d
  where d.id = any (v_ids)
    and d.matter_id = v.id
    and d.added_by = p_viewer
    and d.added_by_user = auth.uid()
    and d.entry_id is null;
  if v_found <> cardinality(v_ids) then
    raise exception 'attachment_invalid';
  end if;

  insert into public.matter_entries (
    matter_id, org_id, type, author_role, author_user_id, author_name, body
  )
  values (v.id, v.org_id, 'message', p_viewer, auth.uid(), app.matter_author_name(p_viewer), v_body)
  returning * into v_entry;

  update public.matter_documents set entry_id = v_entry.id where id = any (v_ids);
  update public.matters set updated_at = now() where id = v.id;

  return app.matter_entry_json(v_entry);
end;
$$;

-- Only the author withdraws; the entry stays (contract §5.6).
create or replace function public.legal_withdraw_message(
  p_viewer text,
  p_matter uuid,
  p_org    uuid,
  p_entry  uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       public.matters;
  v_entry public.matter_entries;
begin
  v := app.matter_for(p_viewer, p_matter, p_org);
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;

  select * into v_entry from public.matter_entries e
  where e.id = p_entry and e.matter_id = v.id and e.type = 'message'
  for update;
  if v_entry.id is null then
    raise exception 'entry_not_found';
  end if;
  if v_entry.author_user_id is distinct from auth.uid() or v_entry.author_role <> p_viewer then
    raise exception 'not_author';
  end if;
  if v_entry.withdrawn_at is not null then
    return;
  end if;

  update public.matter_entries set withdrawn_at = now() where id = v_entry.id;
  update public.matters set updated_at = now() where id = v.id;
end;
$$;

-- `PATCH /api/v1/advocate/matters/{id}`. Each change is an event in the record.
create or replace function public.legal_update_matter(
  p_matter   uuid,
  p_stage    public.matter_stage,
  p_deadline date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       public.matters;
  v_name  text;
  v_today date;
begin
  if app.current_advocate_id() is null then
    raise exception 'not_an_advocate';
  end if;
  v := app.matter_for('advocate', p_matter, null);
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;
  if p_stage is null or p_stage = 'awaiting_acceptance' then
    raise exception 'stage_invalid';
  end if;

  v_name := app.matter_author_name('advocate');
  select (now() at time zone o.timezone)::date into v_today from public.orgs o where o.id = v.org_id;

  if v.stage = 'awaiting_acceptance' or p_stage <> v.stage then
    insert into public.matter_entries (
      matter_id, org_id, type, author_role, author_user_id, author_name, event_kind, event_stage
    )
    values (
      v.id, v.org_id, 'event', 'advocate', auth.uid(), v_name,
      case when v.stage = 'awaiting_acceptance' then 'accepted' else 'stage_changed' end,
      p_stage
    );
  end if;

  -- Closing makes the deadline moot; one event says so, not two.
  if p_deadline is distinct from v.next_deadline_on
     and not (p_stage in ('recovered', 'closed') and p_deadline is null) then
    insert into public.matter_entries (
      matter_id, org_id, type, author_role, author_user_id, author_name, event_kind, event_date
    )
    values (
      v.id, v.org_id, 'event', 'advocate', auth.uid(), v_name,
      case when p_deadline is null then 'deadline_cleared' else 'deadline_set' end,
      p_deadline
    );
  end if;

  update public.matters
  set stage = p_stage,
      next_deadline_on = p_deadline,
      advocate_accepted = true,
      closed_on = case when p_stage in ('recovered', 'closed') then v_today end
  where id = v.id;
end;
$$;

revoke execute on function
  public.legal_eligible(uuid),
  public.legal_create_matters(uuid, uuid[], uuid, text, text),
  public.legal_matters(text, uuid),
  public.legal_matter(text, uuid, uuid),
  public.legal_add_document(text, uuid, uuid, text, bigint),
  public.legal_post_message(text, uuid, uuid, text, uuid[]),
  public.legal_withdraw_message(text, uuid, uuid, uuid),
  public.legal_update_matter(uuid, public.matter_stage, date)
from public, anon;

grant execute on function
  public.legal_eligible(uuid),
  public.legal_create_matters(uuid, uuid[], uuid, text, text),
  public.legal_matters(text, uuid),
  public.legal_matter(text, uuid, uuid),
  public.legal_add_document(text, uuid, uuid, text, bigint),
  public.legal_post_message(text, uuid, uuid, text, uuid[]),
  public.legal_withdraw_message(text, uuid, uuid, uuid),
  public.legal_update_matter(uuid, public.matter_stage, date)
to authenticated;
