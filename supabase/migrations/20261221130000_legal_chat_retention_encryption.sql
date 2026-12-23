-- Legal matters: encrypted chats and a 60-day chat retention period.
--
-- Encryption. Message bodies and attachment bytes are encrypted by the API
-- (AES-256-GCM, src/lib/services/legal-crypto.server.ts) before they reach
-- the database or storage, with a key held only as a server secret
-- (MATTER_ENCRYPTION_KEY). Postgres, storage, backups and the audit log hold
-- ciphertext. This is server-side encryption, not end-to-end: the API can
-- decrypt, because it has to show the thread to both sides.
--
-- Retention. A matter's chat (messages and attached files) is deleted 60 days
-- after the matter opens. The advocate can extend it by 30 days at a time, as
-- often as needed. The matter itself, its stage and its events stay. Deleting
-- the chat also removes its copies from the audit log, so deleted means
-- deleted. This replaces the "never deleted" rule in contract §5.6 for chat
-- content only.

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------
alter table public.matters
  -- The default covers every new matter: it opens now, so its chat lasts 60 days.
  add column chat_expires_at timestamptz not null default (now() + interval '60 days'),
  add column chat_deleted_at timestamptz;

update public.matters set chat_expires_at = created_at + interval '60 days';

create index matters_chat_expiry_idx on public.matters (chat_expires_at)
  where chat_deleted_at is null;

-- Ciphertext is longer than the text it hides.
alter table public.matter_entries drop constraint matter_entries_body_check;
alter table public.matter_entries
  add constraint matter_entries_body_check check (char_length(body) <= 30000);

alter table public.matter_entries drop constraint matter_entries_event_kind_check;
alter table public.matter_entries
  add constraint matter_entries_event_kind_check check (event_kind in (
    'opened', 'accepted', 'stage_changed', 'deadline_set', 'deadline_cleared',
    'chat_extended', 'chat_deleted'
  ));

-- An encrypted file carries 28 bytes more than the original (IV and tag), so
-- a 25 MB file needs a little headroom.
update storage.buckets set file_size_limit = 26215424 where id = 'matter-documents';

-- ---------------------------------------------------------------------------
-- Reads and writes that change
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

-- ---------------------------------------------------------------------------
-- `POST /api/v1/advocate/matters/{id}/extend-chat`: keeps the chat 30 days
-- longer than its current expiry. Advocate only, unlimited, and allowed on a
-- closed matter, whose record the advocate may still need. Returns the new
-- expiry.
-- ---------------------------------------------------------------------------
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
  if v.chat_deleted_at is not null then
    raise exception 'chat_deleted';
  end if;

  update public.matters
  set chat_expires_at = chat_expires_at + interval '30 days'
  where id = v.id
  returning chat_expires_at into v_until;

  insert into public.matter_entries (
    matter_id, org_id, type, author_role, author_user_id, author_name, event_kind, event_date
  )
  select v.id, v.org_id, 'event', 'advocate', auth.uid(), app.matter_author_name('advocate'),
         'chat_extended', (v_until at time zone o.timezone)::date
  from public.orgs o where o.id = v.org_id;

  return v_until;
end;
$$;

revoke execute on function public.legal_extend_chat(uuid) from public, anon;
grant execute on function public.legal_extend_chat(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Purge. Called by the `legal-chat-purge` job through
-- `/api/v1/internal/legal/purge`, which removes the files from storage first
-- (through the Storage API, so the bytes are really gone) and then calls
-- legal_purge_chat for each matter. Service role only.
-- ---------------------------------------------------------------------------
create or replace function public.legal_chat_purge_due(p_limit int default 100)
returns table (matter_id uuid, storage_keys text[])
language sql
stable
security definer
set search_path = ''
as $$
  select m.id,
         coalesce(
           (select array_agg(d.storage_key) from public.matter_documents d where d.matter_id = m.id),
           '{}'
         )
  from public.matters m
  where m.chat_deleted_at is null and m.chat_expires_at <= now()
  order by m.chat_expires_at
  limit p_limit;
$$;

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
  -- Re-checked under the lock: an extension may have landed since the job listed it.
  if v.id is null or v.chat_deleted_at is not null or v.chat_expires_at > now() then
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

  update public.matters set chat_deleted_at = now() where id = v.id;

  insert into public.matter_entries (matter_id, org_id, type, event_kind)
  values (v.id, v.org_id, 'event', 'chat_deleted');
end;
$$;

revoke execute on function public.legal_chat_purge_due(int) from public, anon, authenticated;
revoke execute on function public.legal_purge_chat(uuid) from public, anon, authenticated;
grant execute on function public.legal_chat_purge_due(int) to service_role;
grant execute on function public.legal_purge_chat(uuid) to service_role;

-- Daily at 02:15 IST (20:45 UTC), outside working hours.
select cron.schedule(
  'legal-chat-purge',
  '45 20 * * *',
  $$select app.cron_post('/api/v1/internal/legal/purge', 300000)$$
);
