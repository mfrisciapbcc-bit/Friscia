-- =====================================================================
-- Groundwork team database
--
-- Run this whole file once in Supabase: SQL Editor -> New query ->
-- paste -> Run. It is safe to run again later (for example after an
-- app update); it will not delete data.
--
-- THE FIRST TIME YOU RUN IT: change the email address in step 7 at the
-- bottom to the email you will sign in with. That account becomes the
-- first admin, and admins bring everyone else in from the app's Team page.
-- On later runs there is nothing to edit.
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


-- 1c. Safety rails on the team list -------------------------------------------
-- These run inside the database, so they hold no matter how a change is made.

-- Removing someone resets the invite link in the same step, so the link
-- they knew can't be used to walk back in. (Only if a link is on.)
create or replace function public.invite_reset_on_removal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.team_invite
     set code = replace(gen_random_uuid()::text, '-', ''),
         set_at = now(),
         set_by = coalesce(auth.jwt() ->> 'email', 'removal')
   where id = 'main' and code is not null;
  return null;
end;
$$;

drop trigger if exists invite_reset_on_removal on public.members;
create trigger invite_reset_on_removal after delete on public.members
  for each row execute function public.invite_reset_on_removal();

-- Admin rights can only go to someone who already has an account, so an
-- admin slot can never sit waiting for whoever signs up with that email
-- first. And the team always keeps at least one admin.
-- (Step 7 below, run from the SQL Editor, is the one exception: it names the
-- very first admin before any account exists.)
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('INSERT', 'UPDATE') and new.role = 'admin' then
    -- Changes made from the app carry the signed-in person's email; the SQL Editor does not.
    if coalesce(auth.jwt() ->> 'email', '') <> '' then
      if not exists (select 1 from auth.users u where lower(u.email) = new.email) then
        raise exception 'This person has to create their account before they can be made an admin.'
          using errcode = '23514';
      end if;
    end if;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'admin'
     and (tg_op = 'DELETE' or new.role <> 'admin' or new.email <> old.email) then
    -- One at a time: two admins removing each other at the same instant can't both get through.
    perform pg_advisory_xact_lock(hashtext('public.members:last-admin'));
    if not exists (select 1 from public.members m where m.role = 'admin' and m.email <> old.email) then
      raise exception 'The team needs at least one admin. Make someone else an admin first.'
        using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists members_guard on public.members;
create trigger members_guard before insert or update or delete on public.members
  for each row execute function public.members_guard();

revoke execute on function public.invite_reset_on_removal(), public.members_guard() from public, anon, authenticated;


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

-- Markups on a drawing sheet are saved one at a time (added, or replaced by
-- id), so two people marking up the same sheet at once both keep their work.
create or replace function public.upsert_markup(p_id text, p_markup jsonb)
returns void language sql security invoker set search_path = public as $$
  update public.records r
     set data = r.data || jsonb_build_object('markups',
           case
             when jsonb_typeof(r.data -> 'markups') = 'array'
              and exists (select 1 from jsonb_array_elements(r.data -> 'markups') m where m ->> 'id' = p_markup ->> 'id')
             then (select jsonb_agg(case when t.m ->> 'id' = p_markup ->> 'id' then p_markup else t.m end order by t.ord)
                     from jsonb_array_elements(r.data -> 'markups') with ordinality as t(m, ord))
             when jsonb_typeof(r.data -> 'markups') = 'array'
             then (r.data -> 'markups') || jsonb_build_array(p_markup)
             else jsonb_build_array(p_markup)
           end)
   where r.id = p_id and r.tool = 'drawings' and coalesce(p_markup ->> 'id', '') <> '';
$$;

create or replace function public.remove_markup(p_id text, p_markup_id text)
returns void language sql security invoker set search_path = public as $$
  update public.records r
     set data = r.data || jsonb_build_object('markups',
           coalesce((select jsonb_agg(t.m order by t.ord)
                       from jsonb_array_elements(r.data -> 'markups') with ordinality as t(m, ord)
                      where t.m ->> 'id' is distinct from p_markup_id), '[]'::jsonb))
   where r.id = p_id and r.tool = 'drawings' and jsonb_typeof(r.data -> 'markups') = 'array';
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
-- The checks are written as (select ...) so Postgres works the answer out once
-- per request instead of once for every row.

do $$
declare t text;
begin
  foreach t in array array['projects', 'companies', 'contacts', 'records', 'app_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Team members can read and write" on public.%I', t);
    execute format(
      'create policy "Team members can read and write" on public.%I for all to authenticated using ((select public.is_member())) with check ((select public.is_member()))', t);
    execute format('revoke truncate, references, trigger on public.%I from authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- The team list itself: admins see and manage everyone; everyone else can
-- see only their own entry (so a newcomer can't browse the list of emails).
alter table public.members enable row level security;
drop policy if exists "Members can see the team" on public.members;
drop policy if exists "Members can see their own entry" on public.members;
create policy "Members can see their own entry" on public.members
  for select to authenticated using (email = lower(coalesce(auth.jwt() ->> 'email', '')));
drop policy if exists "Admins manage the team" on public.members;
create policy "Admins manage the team" on public.members
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
revoke truncate, references, trigger on public.members from authenticated;
grant select, insert, update, delete on public.members to authenticated;
revoke all on public.members from anon;

revoke execute on function public.is_member(), public.is_admin() from public, anon;
grant execute on function public.is_member(), public.is_admin() to authenticated;
revoke execute on function public.get_invite(), public.set_invite(text), public.join_team(text) from public, anon;
grant execute on function public.get_invite(), public.set_invite(text), public.join_team(text) to authenticated;
revoke execute on function public.patch_record(text, jsonb), public.append_comment(text, jsonb, jsonb),
  public.create_record(text, text, text, text, int, jsonb),
  public.upsert_markup(text, jsonb), public.remove_markup(text, text) from public, anon;
grant execute on function public.patch_record(text, jsonb), public.append_comment(text, jsonb, jsonb),
  public.create_record(text, text, text, text, int, jsonb),
  public.upsert_markup(text, jsonb), public.remove_markup(text, text) to authenticated;


-- 5. File attachments ---------------------------------------------------------
-- A private storage bucket; only team members can upload, open or delete.

insert into storage.buckets (id, name, public)
values ('attachments', 'attachments', false)
on conflict (id) do nothing;

drop policy if exists "Team members read attachments" on storage.objects;
create policy "Team members read attachments" on storage.objects
  for select to authenticated using (bucket_id = 'attachments' and (select public.is_member()));
drop policy if exists "Team members upload attachments" on storage.objects;
create policy "Team members upload attachments" on storage.objects
  for insert to authenticated with check (bucket_id = 'attachments' and (select public.is_member()));
drop policy if exists "Team members delete attachments" on storage.objects;
create policy "Team members delete attachments" on storage.objects
  for delete to authenticated using (bucket_id = 'attachments' and (select public.is_member()));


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


-- 6b. Assistant ---------------------------------------------------------------
-- The AI assistant answers through a small server function in this Supabase
-- project (the "assistant" Edge Function; DEPLOY.md, "Turn on the assistant").
-- This section holds its settings and keeps count of how much each person
-- uses it. The AI key itself is never stored in the database.

-- The assistant's "day" starts at midnight Chicago time. This is the only
-- place that says so: the daily limit and the usage figures all go through it.
create or replace function public.ai_day(p_at timestamptz default now()) returns date
language sql stable set search_path = public as $$
  select (p_at at time zone 'America/Chicago')::date;
$$;

-- The AI models the assistant may run on. Anything else is filed under "other".
-- KEEP IN STEP with src/lib/aiModels.ts and ALLOWED_MODELS in
-- supabase/functions/assistant/index.ts (tests/relay/relay-test.mjs fails if they differ).
create or replace function public.ai_model(p_model text) returns text
language sql immutable set search_path = public as $$
  select case when p_model in ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5') then p_model else 'other' end;
$$;

-- Settings: a single row. Everyone on the team can read it; only admins can
-- change it (from the Team page). "model" is empty until an admin picks one,
-- which means "use the app's default".
create table if not exists public.ai_settings (
  id           text primary key default 'main' check (id = 'main'),
  model        text check (model is null or model ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  daily_limit  int  not null default 300 check (daily_limit between 0 and 10000),
  updated_at   timestamptz not null default now(),
  updated_by   text default (auth.jwt() ->> 'email')
);
insert into public.ai_settings (id) values ('main') on conflict (id) do nothing;

drop trigger if exists touch_ai_settings on public.ai_settings;
create trigger touch_ai_settings before update on public.ai_settings
  for each row execute function public.touch_row();

alter table public.ai_settings enable row level security;
drop policy if exists "Team members can read the assistant settings" on public.ai_settings;
create policy "Team members can read the assistant settings" on public.ai_settings
  for select to authenticated using ((select public.is_member()));
drop policy if exists "Admins can add the assistant settings" on public.ai_settings;
create policy "Admins can add the assistant settings" on public.ai_settings
  for insert to authenticated with check ((select public.is_admin()));
drop policy if exists "Admins can change the assistant settings" on public.ai_settings;
create policy "Admins can change the assistant settings" on public.ai_settings
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.ai_settings from public, anon, authenticated;
grant select, insert, update on public.ai_settings to authenticated;

-- Usage: one row per day, person and AI model. "requests" is what the daily
-- limit counts; the token columns are what the cost estimate on the Team page
-- is worked out from. Admins can read every row and a team member only their
-- own. Nobody can write to this table directly: the two functions below are
-- the only way in, and they only ever touch the caller's own rows.
create table if not exists public.ai_usage (
  day                 date   not null,
  email               text   not null check (email = lower(email)),
  model               text   not null,
  requests            int    not null default 0 check (requests >= 0),
  finished            int    not null default 0 check (finished >= 0 and finished <= requests),
  input_tokens        bigint not null default 0 check (input_tokens >= 0),
  output_tokens       bigint not null default 0 check (output_tokens >= 0),
  cache_read_tokens   bigint not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens  bigint not null default 0 check (cache_write_tokens >= 0),
  updated_at          timestamptz not null default now(),
  primary key (day, email, model)
);

alter table public.ai_usage enable row level security;
drop policy if exists "Admins see all assistant usage, members their own" on public.ai_usage;
create policy "Admins see all assistant usage, members their own" on public.ai_usage
  for select to authenticated using (
    (select public.is_admin())
    or ((select public.is_member()) and email = lower(coalesce((select auth.jwt()) ->> 'email', '')))
  );
revoke all on public.ai_usage from public, anon, authenticated;
grant select on public.ai_usage to authenticated;

-- One ticket for every request that is under way. ai_begin hands a ticket to
-- the assistant's server function, which hands it back to ai_finish when the
-- answer is done, so the tokens are added to the right row exactly once.
-- Nobody can read or write this table directly, so a ticket cannot be
-- borrowed or guessed: only whoever called ai_begin ever sees it. Tickets
-- older than a day (a request that never finished) are cleared out by ai_begin.
create table if not exists public.ai_tickets (
  ticket      uuid primary key default gen_random_uuid(),
  day         date not null,
  email       text not null,
  model       text not null,
  created_at  timestamptz not null default now()
);
create index if not exists ai_tickets_email on public.ai_tickets (email, created_at);
alter table public.ai_tickets enable row level security;
revoke all on public.ai_tickets from public, anon, authenticated;

-- Called by the assistant's server function before every request to the AI,
-- with the caller's own sign-in. In one step it works out who is asking,
-- checks they are on the team and under today's limit, and counts the request.
-- One person's requests are counted one at a time, so a burst of requests
-- sent at the same moment cannot slip past the limit. An allowed request also
-- gets a ticket, which only the caller sees, for reporting what it used.
create or replace function public.ai_begin(p_model text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email  text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_model  text := public.ai_model(p_model);
  v_role   text;
  v_limit  int;
  v_used   int;
  v_day    date;
  v_ticket uuid;
begin
  if v_email <> '' then
    select m.role into v_role from public.members m where m.email = v_email;
  end if;
  if v_role is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_member', 'limit', 0, 'used', 0, 'admin', false);
  end if;
  perform pg_advisory_xact_lock(hashtext('ai_usage'), hashtext(v_email));
  v_day := public.ai_day();
  select coalesce((select s.daily_limit from public.ai_settings s where s.id = 'main'), 300) into v_limit;
  select coalesce(sum(u.requests), 0) into v_used
    from public.ai_usage u where u.day = v_day and u.email = v_email;
  if v_used >= v_limit then
    return jsonb_build_object('allowed', false, 'reason', 'limit', 'limit', v_limit, 'used', v_used, 'admin', v_role = 'admin');
  end if;
  insert into public.ai_usage (day, email, model, requests)
  values (v_day, v_email, v_model, 1)
  on conflict (day, email, model) do update set requests = public.ai_usage.requests + 1, updated_at = now();
  delete from public.ai_tickets t where t.email = v_email and t.created_at < now() - interval '1 day';
  insert into public.ai_tickets (day, email, model) values (v_day, v_email, v_model) returning ticket into v_ticket;
  return jsonb_build_object('allowed', true, 'reason', 'ok', 'limit', v_limit, 'used', v_used + 1, 'admin', v_role = 'admin', 'ticket', v_ticket);
end;
$$;

-- Called when a request has finished, with the ticket ai_begin gave it, to add
-- what it used to the caller's row. Team members could call this themselves,
-- so it is built to be harmless:
--   * it needs the ticket, and each ticket works once, for its own person, day
--     and model. A member never sees the tickets of the requests that really
--     went to the AI, so they cannot report over them, and they cannot reach
--     anyone else's row or invent a model;
--   * it never adds a request. "p_answered => false" (the AI service could not
--     be reached at all) takes back the request its ticket counted, so trying
--     again costs nothing; a member can only ever take back a request they
--     counted themselves with ai_begin and never used;
--   * negative numbers count as zero, and each request is capped at what one
--     request can really use: at most three passes of the AI (a summary of a
--     long conversation, an answer that is declined part-way, and the answer
--     from the model that takes over), each reading at most 1,000,000 tokens
--     and writing at most 32,000 (the assistant's own cap on an answer).
-- An older version took the model and no ticket; it is removed first.
drop function if exists public.ai_finish(text, bigint, bigint, bigint, bigint);
create or replace function public.ai_finish(
  p_ticket uuid,
  p_input_tokens bigint default 0,
  p_output_tokens bigint default 0,
  p_cache_read_tokens bigint default 0,
  p_cache_write_tokens bigint default 0,
  p_answered boolean default true
) returns void
language plpgsql security definer set search_path = public as $$
declare
  c_read_cap  constant bigint := 3 * 1000000;
  c_write_cap constant bigint := 3 * 32000;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_day   date;
  v_model text;
  v_in    bigint := greatest(0, least(coalesce(p_input_tokens, 0), c_read_cap));
  v_read  bigint;
  v_write bigint;
  v_out   bigint := greatest(0, least(coalesce(p_output_tokens, 0), c_write_cap));
begin
  if v_email = '' or p_ticket is null or not exists (select 1 from public.members m where m.email = v_email) then
    return;
  end if;
  delete from public.ai_tickets t where t.ticket = p_ticket and t.email = v_email
    returning t.day, t.model into v_day, v_model;
  if v_day is null then
    return;
  end if;
  if p_answered is false then
    update public.ai_usage u
       set requests = u.requests - 1, updated_at = now()
     where u.day = v_day and u.email = v_email and u.model = v_model and u.requests > u.finished;
    return;
  end if;
  -- Everything read (fresh, from the cache, or into the cache) shares one cap.
  v_read  := greatest(0, least(coalesce(p_cache_read_tokens, 0), c_read_cap - v_in));
  v_write := greatest(0, least(coalesce(p_cache_write_tokens, 0), c_read_cap - v_in - v_read));
  update public.ai_usage u
     set finished = least(u.finished + 1, u.requests),
         input_tokens = u.input_tokens + v_in,
         output_tokens = u.output_tokens + v_out,
         cache_read_tokens = u.cache_read_tokens + v_read,
         cache_write_tokens = u.cache_write_tokens + v_write,
         updated_at = now()
   where u.day = v_day and u.email = v_email and u.model = v_model;
end;
$$;

-- Where the caller stands today, without counting anything. Used by the
-- "Check connection" button on the Team page.
create or replace function public.ai_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_role  text;
begin
  if v_email <> '' then
    select m.role into v_role from public.members m where m.email = v_email;
  end if;
  if v_role is null then
    return jsonb_build_object('member', false, 'admin', false, 'limit', 0, 'used', 0);
  end if;
  return jsonb_build_object(
    'member', true,
    'admin', v_role = 'admin',
    'limit', coalesce((select s.daily_limit from public.ai_settings s where s.id = 'main'), 300),
    'used', (select coalesce(sum(u.requests), 0) from public.ai_usage u where u.day = public.ai_day() and u.email = v_email)
  );
end;
$$;

-- Totals per person and AI model for the last so-many days, for the usage
-- table on the Team page. It reads the usage table as the caller, so an admin
-- gets everyone and anyone else gets only their own.
create or replace function public.ai_usage_summary(p_days int default 30) returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_agg(t order by t.email, t.model), '[]'::jsonb)
    from (
      select u.email, u.model,
             sum(u.requests)::bigint as requests,
             coalesce(sum(u.requests) filter (where u.day = public.ai_day()), 0)::bigint as requests_today,
             sum(u.input_tokens)::bigint as input_tokens,
             sum(u.output_tokens)::bigint as output_tokens,
             sum(u.cache_read_tokens)::bigint as cache_read_tokens,
             sum(u.cache_write_tokens)::bigint as cache_write_tokens
        from public.ai_usage u
       where u.day > public.ai_day() - greatest(1, least(coalesce(p_days, 30), 366))
       group by u.email, u.model
    ) t;
$$;

revoke execute on function public.ai_day(timestamptz), public.ai_model(text), public.ai_begin(text),
  public.ai_finish(uuid, bigint, bigint, bigint, bigint, boolean),
  public.ai_status(), public.ai_usage_summary(int) from public, anon;
grant execute on function public.ai_day(timestamptz), public.ai_model(text), public.ai_begin(text),
  public.ai_finish(uuid, bigint, bigint, bigint, bigint, boolean),
  public.ai_status(), public.ai_usage_summary(int) to authenticated;

-- Tell the API layer about the new functions straight away.
notify pgrst, 'reload schema';


-- 7. First admin --------------------------------------------------------------
-- >>> FIRST TIME ONLY: change you@yourcompany.com on the "v_email" line below
-- >>> to the email you will sign in with, then run the file.
-- Running the file again later (after an app update)? Leave this as it is:
-- the placeholder is never added to the team, and every admin who has an
-- account keeps their admin rights.

do $$
declare
  v_placeholder constant text := 'you@' || 'yourcompany.com';
  v_email text := lower(trim('you@yourcompany.com'));
begin
  if v_email = v_placeholder then
    if not exists (select 1 from public.members m where m.role = 'admin' and m.email <> v_placeholder) then
      raise exception 'Step 7: replace you@yourcompany.com with the email you will sign in with, then run the file again.';
    end if;
  else
    insert into public.members (email, role, added_by)
    values (v_email, 'admin', 'setup')
    on conflict (email) do update set role = 'admin';
  end if;

  -- Tidy-up, on every run:
  -- An earlier, unedited run may have added the placeholder as an admin. Remove it.
  delete from public.members m where m.email = v_placeholder;
  -- Earlier versions let an admin spot be given to an email before that person had
  -- an account. Once the team has an admin with a real account, any such waiting
  -- spot goes back to regular access (make them an admin again from the Team page
  -- after they sign up), so it can't be claimed by whoever registers that email first.
  update public.members m
     set role = 'member'
   where m.role = 'admin'
     and m.email <> v_email
     and coalesce(m.added_by, '') <> 'setup'
     and not exists (select 1 from auth.users u where lower(u.email) = m.email)
     and exists (select 1 from public.members o join auth.users u on lower(u.email) = o.email where o.role = 'admin');
end $$;
