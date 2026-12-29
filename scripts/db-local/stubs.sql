-- Stand-ins for the parts of Supabase the migrations touch, so they can be
-- applied to a plain Postgres 16 for local checks. Not used in any deploy.
-- Roles are cluster-wide, so a rebuild finds them already there.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  raw_user_meta_data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
-- Supabase reads the caller from the JWT; tests set request.jwt.claim.sub.
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon')
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create schema extensions;
create schema cron;
create table cron.job (
  jobid bigserial primary key, jobname text unique, schedule text, command text,
  active boolean not null default true
);
create table cron.job_run_details (runid bigserial primary key, end_time timestamptz);
create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint
language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid
$$;
create function cron.alter_job(job_id bigint, active boolean) returns void
language sql as $$ update cron.job set active = alter_job.active where jobid = job_id $$;

create schema net;
create table net._http_response (
  id bigint primary key, status_code int, content text, created timestamptz default now()
);
create function net.http_post(
  url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
  timeout_milliseconds int default 2000
) returns bigint language sql as $$ select 1::bigint $$;

create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);

-- Supabase's defaults: the API roles get every privilege on objects in
-- public, and RLS (plus explicit revokes) decides the rest.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- Storage, as far as the legal-matter migrations touch it.
create schema storage;
create table storage.buckets (
  id text primary key, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid
);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
