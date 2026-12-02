-- =====================================================================
-- Groundwork team database
--
-- Run this whole file once in Supabase: SQL Editor -> New query ->
-- paste -> Run. It is safe to run again later (for example after an
-- app update); it will not delete data.
--
-- BEFORE YOU RUN IT: change the email address in step 7 at the bottom
-- to the email you will sign in with. That account becomes the first
-- admin, and admins add everyone else from the app's Team page.
-- =====================================================================


-- 1. Team access list ---------------------------------------------------
-- Only people whose sign-in email is on this list can see or change
-- anything, even if they manage to create an account.

create table if not exists public.members (
  email      text primary key check (email = lower(email)),
  role       text not null default 'member' check (role in ('admin', 'member')),
  added_at   timestamptz not null default now(),
  added_by   text
);

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m
    where m.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members m
    where m.email = lower(coalesce(auth.jwt() ->> 'email', '')) and m.role = 'admin'
  );
$$;


-- 1b. Invite link -----------------------------------------------------------
-- An admin can turn on one invite link from the Team page. Anyone who opens
-- it can create an account with any email and joins the team on the spot.
-- The secret code inside the link is never readable from the table itself:
-- only admins can fetch or change it, through the functions below. Turning
-- the link off, or resetting it, stops the old link working immediately.

create table if not exists public.team_invite (
  id      text primary key default 'main' check (id = 'main'),
  code    text check (code is null or length(code) >= 20),
  set_at  timestamptz not null default now(),
  set_by  text
);
alter table public.team_invite enable row level security;  -- no policies on purpose
revoke all on public.team_invite from public, anon, authenticated;

create or replace function public.get_invite() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can see the invite link' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('code', i.code, 'set_at', i.set_at, 'set_by', i.set_by)
      from public.team_invite i where i.id = 'main'
  );
end;
$$;

-- Pass a new code to turn the link on or reset it; pass null to turn it off.
create or replace function public.set_invite(p_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can change the invite link' using errcode = '42501';
  end if;
  if p_code is not null and length(p_code) < 20 then
    raise exception 'Invite code is too short';
  end if;
  insert into public.team_invite (id, code, set_at, set_by)
  values ('main', p_code, now(), auth.jwt() ->> 'email')
  on conflict (id) do update set code = excluded.code, set_at = excluded.set_at, set_by = excluded.set_by;
end;
$$;

-- Called by a signed-in person who opened the invite link. Adds their email
-- to the team when the code matches. Returns true when they are on the team.
create or replace function public.join_team(p_code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_code  text;
begin
  if v_email = '' then
    return false;
  end if;
  if exists (select 1 from public.members m where m.email = v_email) then
    return true;
  end if;
  select i.code into v_code from public.team_invite i where i.id = 'main';
  if v_code is null or p_code is null or p_code <> v_code then
    return false;
  end if;
  insert into public.members (email, role, added_by)
  values (v_email, 'member', 'invite link')
  on conflict (email) do nothing;
  return true;
end;
$$;


-- 2. App data ---------------------------------------------------------------
-- Each row stores one app object (project, company, person, RFI,
-- submittal, ...) as JSON, so new fields in the app need no migration.

create table if not exists public.projects (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email')
);

create table if not exists public.companies (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email')
);

create table if not exists public.contacts (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email')
);

-- RFIs, submittals, change orders, daily logs, punch items, etc.
create table if not exists public.records (
  id          text primary key,
  project_id  text not null references public.projects (id) on delete cascade,
  tool        text not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email')
);
create index if not exists records_project_tool_idx on public.records (project_id, tool);

create table if not exists public.app_settings (
  id          text primary key,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email')
);

create or replace function public.touch_row() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.jwt() ->> 'email', new.updated_by);
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['projects', 'companies', 'contacts', 'records', 'app_settings'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s for each row execute function public.touch_row()', t);
  end loop;
end $$;


-- 3. Safe concurrent edits ---------------------------------------------------
-- These merge a change into an item on the server, so two people editing
-- or commenting on the same RFI at once don't overwrite each other.

create or replace function public.patch_record(p_id text, p_patch jsonb)
returns void language sql security invoker set search_path = public as $$
  update public.records set data = data || p_patch where id = p_id;
$$;

create or replace function public.append_comment(p_id text, p_comment jsonb, p_patch jsonb default '{}'::jsonb)
returns void language sql security invoker set search_path = public as $$
  update public.records
     set data = (data || p_patch)
                || jsonb_build_object('comments', coalesce(data -> 'comments', '[]'::jsonb) || jsonb_build_array(p_comment))
   where id = p_id;
$$;

-- Creates an item with the next number for its project and tool
-- (RFI-012, SUB-004, ...). Numbers never collide, even when two people
-- create items at the same moment.
create or replace function public.create_record(
  p_id text, p_project_id text, p_tool text, p_prefix text, p_pad int, p_data jsonb
) returns text language plpgsql security invoker set search_path = public as $$
declare
  n   int;
  num text;
begin
  perform pg_advisory_xact_lock(hashtext(p_project_id || ':' || p_tool));
  select coalesce(max((regexp_match(r.data ->> 'number', '(\d+)\s*$'))[1]::int), 0) + 1
    into n
    from public.records r
   where r.project_id = p_project_id and r.tool = p_tool;
  num := p_prefix || case when length(n::text) >= p_pad then n::text else lpad(n::text, p_pad, '0') end;
  insert into public.records (id, project_id, tool, data)
  values (p_id, p_project_id, p_tool, p_data || jsonb_build_object('number', num, 'id', p_id, 'projectId', p_project_id));
  return num;
end;
$$;


-- 4. Row-level security: members only ------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['projects', 'companies', 'contacts', 'records', 'app_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Team members can read and write" on public.%I', t);
    execute format(
      'create policy "Team members can read and write" on public.%I for all to authenticated using (public.is_member()) with check (public.is_member())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

alter table public.members enable row level security;
drop policy if exists "Members can see the team" on public.members;
create policy "Members can see the team" on public.members
  for select to authenticated using (public.is_member());
drop policy if exists "Admins manage the team" on public.members;
create policy "Admins manage the team" on public.members
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.members to authenticated;
revoke all on public.members from anon;

revoke execute on function public.is_member(), public.is_admin() from public, anon;
grant execute on function public.is_member(), public.is_admin() to authenticated;
revoke execute on function public.get_invite(), public.set_invite(text), public.join_team(text) from public, anon;
grant execute on function public.get_invite(), public.set_invite(text), public.join_team(text) to authenticated;
revoke execute on function public.patch_record(text, jsonb), public.append_comment(text, jsonb, jsonb),
  public.create_record(text, text, text, text, int, jsonb) from public, anon;
grant execute on function public.patch_record(text, jsonb), public.append_comment(text, jsonb, jsonb),
  public.create_record(text, text, text, text, int, jsonb) to authenticated;


-- 5. File attachments ---------------------------------------------------------
-- A private storage bucket; only team members can upload, open or delete.

insert into storage.buckets (id, name, public)
values ('attachments', 'attachments', false)
on conflict (id) do nothing;

drop policy if exists "Team members read attachments" on storage.objects;
create policy "Team members read attachments" on storage.objects
  for select to authenticated using (bucket_id = 'attachments' and public.is_member());
drop policy if exists "Team members upload attachments" on storage.objects;
create policy "Team members upload attachments" on storage.objects
  for insert to authenticated with check (bucket_id = 'attachments' and public.is_member());
drop policy if exists "Team members delete attachments" on storage.objects;
create policy "Team members delete attachments" on storage.objects
  for delete to authenticated using (bucket_id = 'attachments' and public.is_member());


-- 6. Live updates -------------------------------------------------------------
-- Lets everyone's screen update when a teammate changes something.

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['projects', 'companies', 'contacts', 'records', 'app_settings'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;


-- 7. First admin --------------------------------------------------------------
-- >>> CHANGE THIS to the email you will sign in with, then run the file. <<<

insert into public.members (email, role, added_by)
values (lower('you@yourcompany.com'), 'admin', 'setup')
on conflict (email) do update set role = 'admin';
