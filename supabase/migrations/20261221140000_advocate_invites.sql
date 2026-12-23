-- Advocate invites: how a lawyer joins without us creating their login.
--
-- We create a one-use link, valid for 7 days, optionally locked to the
-- lawyer's email. They open it, sign in or sign up the usual way, and fill in
-- their details. That creates their `advocates` row and links their login,
-- but inactive: businesses don't see them until we have checked their
-- enrolment with the Bar Council and set `active = true` (contract §8).
--
-- Only a SHA-256 hash of the token is stored, so a database read can't be
-- turned into a working link.

create table public.advocate_invites (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- When set, only a login with this email can accept the invite.
  email       text check (email is null or (email = lower(btrim(email)) and email like '%@%')),
  -- Who it is for, for our own records ("Rajat Patel, referred by …").
  note        text check (note is null or char_length(note) <= 500),
  expires_at  timestamptz not null default (now() + interval '7 days'),
  used_at     timestamptz,
  used_by     uuid references auth.users (id) on delete set null,
  advocate_id uuid references public.advocates (id) on delete set null,
  created_at  timestamptz not null default now(),
  -- used_at is the spent marker. used_by may go null later (the login was
  -- deleted); the invite stays spent and the deletion isn't blocked.
  constraint advocate_invites_used check (used_by is null or used_at is not null)
);

-- No policies: only the service role and the functions below touch it.
alter table public.advocate_invites enable row level security;
revoke all on public.advocate_invites from anon, authenticated;

create trigger advocate_invites_audit
  after insert or update or delete on public.advocate_invites
  for each row execute function app.tg_audit();

create or replace function app.advocate_invite_hash(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- ---------------------------------------------------------------------------
-- What the invite page shows before and after sign-in. Anyone holding the
-- link may call it; it reveals only the state and the locked email.
-- ---------------------------------------------------------------------------
create or replace function public.advocate_invite_status(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.advocate_invites;
begin
  select * into v from public.advocate_invites i
  where i.token_hash = app.advocate_invite_hash(p_token);

  if v.id is null then
    return jsonb_build_object(
      'state', 'not_found', 'email', null, 'expires_at', null, 'used_by_caller', false
    );
  end if;
  return jsonb_build_object(
    'state', case
      when v.used_at is not null then 'used'
      when v.expires_at <= now() then 'expired'
      else 'valid'
    end,
    'email', v.email,
    'expires_at', v.expires_at,
    -- Lets the page tell the person who used it apart from anyone else.
    'used_by_caller', coalesce(v.used_by = auth.uid(), false)
  );
end;
$$;

revoke execute on function public.advocate_invite_status(text) from public;
grant execute on function public.advocate_invite_status(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Accept: creates the advocate (inactive), links this login, spends the
-- invite. One transaction, with the invite row locked, so a link can't be
-- used twice.
-- ---------------------------------------------------------------------------
create or replace function public.advocate_accept_invite(p_token text, p_profile jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_email text;
  v       public.advocate_invites;
  v_id    uuid;
begin
  if v_user is null then
    raise exception 'unauthenticated';
  end if;

  select * into v from public.advocate_invites i
  where i.token_hash = app.advocate_invite_hash(p_token)
  for update;

  if v.id is null then raise exception 'invite_not_found'; end if;
  if v.used_at is not null then raise exception 'invite_used'; end if;
  if v.expires_at <= now() then raise exception 'invite_expired'; end if;

  select lower(u.email) into v_email from auth.users u where u.id = v_user;
  if v.email is not null and v.email is distinct from v_email then
    raise exception 'invite_email_mismatch';
  end if;

  -- An advocate is never an org member (contract §8), and one login is one advocate.
  -- The per-user lock is shared with the org_members trigger, so a workspace
  -- can't be created for this login while it is being linked.
  perform pg_advisory_xact_lock(hashtext('advocate_role:' || v_user::text));
  if exists (select 1 from public.org_members m where m.user_id = v_user) then
    raise exception 'invite_org_member';
  end if;
  if exists (select 1 from public.advocate_users au where au.user_id = v_user) then
    raise exception 'already_advocate';
  end if;
  -- Only an approved advocate holds a number (unique among active rows); a
  -- pending applicant's number doesn't block this one.
  if exists (
    select 1 from public.advocates a
    where a.active and a.enrolment_number = btrim(p_profile->>'enrolment_number')
  ) then
    raise exception 'enrolment_taken';
  end if;

  begin
    insert into public.advocates (
      name, enrolment_number, practice, location, jurisdiction, notice_fee,
      responds_in_days, languages, facts, note, active
    ) values (
      btrim(p_profile->>'name'),
      btrim(p_profile->>'enrolment_number'),
      btrim(p_profile->>'practice'),
      btrim(p_profile->>'location'),
      btrim(p_profile->>'jurisdiction'),
      (p_profile->>'notice_fee')::numeric(15, 2),
      (p_profile->>'responds_in_days')::int,
      array(select btrim(x) from jsonb_array_elements_text(p_profile->'languages') x where btrim(x) <> ''),
      array(select btrim(x) from jsonb_array_elements_text(coalesce(p_profile->'facts', '[]')) x where btrim(x) <> ''),
      btrim(p_profile->>'note'),
      false
    )
    returning id into v_id;
  exception
    when unique_violation then raise exception 'enrolment_taken';
    when check_violation or not_null_violation or invalid_text_representation
      or numeric_value_out_of_range then raise exception 'profile_invalid';
  end;

  insert into public.advocate_users (user_id, advocate_id) values (v_user, v_id);
  update public.advocate_invites
  set used_at = now(), used_by = v_user, advocate_id = v_id
  where id = v.id;

  return v_id;
end;
$$;

revoke execute on function public.advocate_accept_invite(text, jsonb) from public, anon;
grant execute on function public.advocate_accept_invite(text, jsonb) to authenticated;
