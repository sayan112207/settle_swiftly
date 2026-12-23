-- Legal matters: review fixes (PR #68).
--
--   * Purge claims a chat before any file is deleted. legal_chat_purge_due
--     sets chat_deleted_at under each matter's lock, so an extension, message
--     or upload either lands first (and the chat is skipped) or is refused.
--     A claimed chat stays listed until legal_purge_chat writes its
--     chat_deleted event, so a failed file removal is retried on the next run.
--   * Messages, uploads, withdrawals and stage updates lock the matter row
--     before their closed and chat_deleted checks, so a concurrent close or
--     purge can't be overwritten.
--   * legal_extend_chat refuses a chat that a purge claimed meanwhile.
--   * Only the API writes to the matter-documents bucket (service role), so
--     every stored file went through its encryption. A claimed chat's files
--     and messages are no longer served.
--   * Purge retries failed chats fewest-attempts first, so one stuck batch
--     can't hold up the rest.
--   * legal_post_message accepts only the API's ciphertext.
--   * An advocate read marks the thread read up to what it returned, and a
--     claimed chat never shows as unread.
--   * An attachment can be sent only once its file is in storage.
--   * Explicit table grants for the tables the API reads or writes directly,
--     since new tables aren't exposed to the API roles by default. A document
--     row follows the storage read rule (unsent: uploader only; claimed: none).
--     Message rows have no direct reads; only the legal RPCs serve them.
--   * Enrolment numbers are unique among active advocates only, so a pending
--     applicant can't block the number's real holder.
--   * An advocate login can't join or create a workspace (contract §8). A
--     per-user advisory lock, shared by the org_members and advocate_users
--     triggers, serialises the two checks for every writer, including a
--     link made by hand in the SQL editor.

-- ---------------------------------------------------------------------------
-- Advocates stay out of workspaces. Checked on every membership write, so
-- create_org and member grants both enforce it.
-- ---------------------------------------------------------------------------
create or replace function app.tg_org_members_no_advocate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Same per-user lock as advocate_accept_invite, so the two can't both pass
  -- their checks concurrently. The query below runs after it, on a fresh
  -- snapshot, and sees a link the other side committed.
  perform pg_advisory_xact_lock(hashtext('advocate_role:' || new.user_id::text));
  if exists (select 1 from public.advocate_users au where au.user_id = new.user_id) then
    raise exception 'advocate_no_workspace';
  end if;
  return new;
end;
$$;

create trigger org_members_no_advocate
  before insert or update of user_id on public.org_members
  for each row execute function app.tg_org_members_no_advocate();

-- The other direction: a login in a workspace can't be linked to an
-- advocate, whether by invite or by hand.
create or replace function app.tg_advocate_users_no_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('advocate_role:' || new.user_id::text));
  if exists (select 1 from public.org_members m where m.user_id = new.user_id) then
    raise exception 'invite_org_member';
  end if;
  return new;
end;
$$;

create trigger advocate_users_no_workspace
  before insert or update of user_id on public.advocate_users
  for each row execute function app.tg_advocate_users_no_workspace();

-- ---------------------------------------------------------------------------
-- Reads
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
    'chat_expires_at', p_matter.chat_expires_at,
    'chat_deleted_at', p_matter.chat_deleted_at,
    -- Advocate view only: a business message since this login last opened it.
    -- A claimed chat shows no messages, so it has none unread either.
    'unread', (
      app.current_advocate_id() is not distinct from p_matter.advocate_id
      and p_matter.chat_deleted_at is null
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

-- ---------------------------------------------------------------------------
-- Writes
-- ---------------------------------------------------------------------------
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
  -- Locked, then re-read: a purge that claims the chat either commits first
  -- (and this sees chat_deleted_at) or waits for this write.
  select * into v from public.matters m where m.id = v.id for update;
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;
  if v.chat_deleted_at is not null then
    raise exception 'chat_deleted';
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
  -- Locked, then re-read: a purge that claims the chat either commits first
  -- (and this sees chat_deleted_at) or waits for this write.
  select * into v from public.matters m where m.id = v.id for update;
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;
  if v.chat_deleted_at is not null then
    raise exception 'chat_deleted';
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_ids
  from unnest(coalesce(p_attachment_ids, '{}')) x where x is not null;
  if cardinality(v_ids) > 10 then
    raise exception 'too_many_attachments';
  end if;
  if v_body = '' and cardinality(v_ids) = 0 then
    raise exception 'message_empty';
  end if;
  -- The body arrives encrypted (legal-crypto.server.ts), so this bounds the
  -- ciphertext; the API checks the 5,000-character limit on the plaintext.
  if char_length(v_body) > 30000 then
    raise exception 'message_too_long';
  end if;
  -- Only the API's ciphertext gets in. A body sent straight to this RPC
  -- would sit in plaintext and fail to decrypt for the other side.
  if v_body <> '' and v_body !~ '^v1:[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'message_not_encrypted';
  end if;

  -- Each attachment: this matter, this side, this user's own upload, not yet sent.
  perform 1 from public.matter_documents d where d.id = any (v_ids) for update;
  select count(*) into v_found
  from public.matter_documents d
  where d.id = any (v_ids)
    and d.matter_id = v.id
    and d.added_by = p_viewer
    and d.added_by_user = auth.uid()
    and d.entry_id is null
    -- Only a file whose bytes are stored can be sent; a registration whose
    -- upload failed stays unsendable.
    and exists (
      select 1 from storage.objects o
      where o.bucket_id = 'matter-documents' and o.name = d.storage_key
    );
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
  -- Locked, then re-read, so a concurrent close is seen before the stage check.
  select * into v from public.matters m where m.id = v.id for update;
  if v.stage in ('recovered', 'closed') then
    raise exception 'matter_closed';
  end if;
  if v.chat_deleted_at is not null then
    raise exception 'chat_deleted';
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
  -- Locked, then re-read, so a concurrent close is seen before the stage check.
  select * into v from public.matters m where m.id = v.id for update;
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

create or replace function public.legal_extend_chat(p_matter uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v       public.matters;
  v_until timestamptz;
begin
  if app.current_advocate_id() is null then
    raise exception 'not_an_advocate';
  end if;
  v := app.matter_for('advocate', p_matter, null);

  -- The condition is re-checked under the row lock: a purge that claimed the
  -- chat meanwhile wins, and the extension is refused rather than reported.
  update public.matters
  set chat_expires_at = chat_expires_at + interval '30 days'
  where id = v.id and chat_deleted_at is null
  returning chat_expires_at into v_until;
  if v_until is null then
    raise exception 'chat_deleted';
  end if;

  insert into public.matter_entries (
    matter_id, org_id, type, author_role, author_user_id, author_name, event_kind, event_date
  )
  select v.id, v.org_id, 'event', 'advocate', auth.uid(), app.matter_author_name('advocate'),
         'chat_extended', (v_until at time zone o.timezone)::date
  from public.orgs o where o.id = v.org_id;

  return v_until;
end;
$$;

-- Storage. Users no longer write to the bucket: the API uploads with the
-- service role after encrypting, so nothing unencrypted can be stored there.
-- Reads stop once a purge has claimed the chat.
drop policy matter_documents_upload on storage.objects;
drop function app.matter_upload_allowed(text);

create or replace function app.matter_download_allowed(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matter_documents d
    join public.matters m on m.id = d.matter_id
    where d.storage_key = p_key
      and m.chat_deleted_at is null
      and app.can_access_matter(d.matter_id)
      and (d.entry_id is not null or d.added_by_user = auth.uid())
  );
$$;

-- ---------------------------------------------------------------------------
-- Purge, in two steps around the Storage API call.
-- ---------------------------------------------------------------------------

-- How many times the job has picked up a claimed chat. Failing chats sink
-- behind fresh ones instead of filling every batch.
alter table public.matters add column chat_purge_attempts int not null default 0;

-- Claims the chats that are due, then picks claimed chats not yet finished,
-- fewest attempts first, with all their storage keys. Volatile: it writes.
create or replace function public.legal_chat_purge_due(p_limit int default 100)
returns table (matter_id uuid, storage_keys text[])
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  -- The WHERE is re-checked on each row's latest version, so an extension
  -- that committed first keeps its chat.
  update public.matters m
  set chat_deleted_at = now()
  where m.id in (
      select x.id from public.matters x
      where x.chat_deleted_at is null and x.chat_expires_at <= now()
      order by x.chat_expires_at
      limit p_limit
    )
    and m.chat_deleted_at is null
    and m.chat_expires_at <= now();

  return query
  with picked as (
    select m.id from public.matters m
    where m.chat_deleted_at is not null
      and not exists (
        select 1 from public.matter_entries e
        where e.matter_id = m.id and e.event_kind = 'chat_deleted'
      )
    order by m.chat_purge_attempts, m.chat_deleted_at
    limit p_limit
  ),
  bumped as (
    update public.matters m
    set chat_purge_attempts = m.chat_purge_attempts + 1
    from picked where m.id = picked.id
    returning m.id
  )
  select b.id,
         coalesce(
           (select array_agg(d.storage_key) from public.matter_documents d where d.matter_id = b.id),
           '{}'::text[]
         )
  from bumped b;
end;
$$;

-- Finishes a claimed chat once its files are gone: deletes the rows and their
-- audit copies, and records the event that ends the claim.
create or replace function public.legal_purge_chat(p_matter uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v         public.matters;
  v_entries text[];
  v_docs    text[];
begin
  select * into v from public.matters m where m.id = p_matter for update;
  if v.id is null or v.chat_deleted_at is null then
    return;
  end if;
  if exists (
    select 1 from public.matter_entries e where e.matter_id = v.id and e.event_kind = 'chat_deleted'
  ) then
    return;
  end if;

  select coalesce(array_agg(d.id::text), '{}') into v_docs
  from public.matter_documents d where d.matter_id = v.id;
  select coalesce(array_agg(e.id::text), '{}') into v_entries
  from public.matter_entries e where e.matter_id = v.id and e.type = 'message';

  delete from public.matter_documents d where d.matter_id = v.id;
  delete from public.matter_entries e where e.matter_id = v.id and e.type = 'message';

  -- The audit trail kept a copy of every message and document row, including
  -- the delete rows just written. Remove them so the chat is really gone; the
  -- trail keeps the matter row's own history and the event below.
  delete from public.audit_log a
  where (a.table_name = 'public.matter_entries' and a.record_id = any (v_entries))
     or (a.table_name = 'public.matter_documents' and a.record_id = any (v_docs));

  delete from public.matter_reads r where r.matter_id = v.id;

  insert into public.matter_entries (matter_id, org_id, type, event_kind)
  values (v.id, v.org_id, 'event', 'chat_deleted');
end;
$$;

-- Direct table access the API needs. RLS still decides which rows.
grant select on public.advocates, public.advocate_users, public.matter_documents to authenticated;

-- The grant above opens matter_documents to direct reads, so a row follows
-- the storage read rule: an unsent upload is the uploader's own, and nothing
-- is served once a purge has claimed the chat.
alter policy matter_documents_select on public.matter_documents
  using (app.matter_download_allowed(storage_key));

-- An enrolment number is unique among active advocates only. A pending
-- applicant (active = false) can't reserve the number against its real
-- holder; approving a duplicate fails instead, for staff to resolve.
alter table public.advocates drop constraint advocates_enrolment_number_key;
create unique index advocates_active_enrolment_key
  on public.advocates (enrolment_number) where active;
grant select on public.matters to service_role;
grant insert on public.advocate_invites to service_role;

-- Message rows are served only by the legal RPCs, which hide a claimed chat.
-- Nothing reads the table directly, so no direct reads: ciphertext and
-- message metadata can't be fetched around that cutoff.
revoke select on public.matter_entries from anon, authenticated;
