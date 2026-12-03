-- Access rules, limits and abuse checks for the assistant section of supabase/schema.sql.
-- Run by tests/relay/db/test-db.sh against a database that already has the schema
-- loaded with owner@example.test as the first admin. Prints one "PASS name" or
-- "FAIL name" line per check.
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned

-- Helpers live in an ordinary schema so every role can reach them.
drop schema if exists t cascade;
create schema t;
create function t.ok(name text, cond boolean) returns text language sql as $$
  select case when coalesce(cond, false) then 'PASS ' else 'FAIL ' end || name;
$$;
-- True when running the statement as the current role is refused.
create function t.refused(stmt text) returns boolean language plpgsql as $$
begin
  execute stmt;
  return false;
exception
  when insufficient_privilege then return true;
  when check_violation then return true;
end $$;
-- How many rows a statement changes when run as the current role.
create function t.changed(stmt text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute stmt;
  get diagnostics n = row_count;
  return n;
end $$;
create function t.act(email text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', email, 'role', 'authenticated')::text, false);
end $$;
grant usage on schema t to anon, authenticated;
grant execute on all functions in schema t to anon, authenticated;

-- People: the owner is the admin (from step 7). Pat and Sam are regular members. Stranger has an account only.
insert into auth.users (email) values ('owner@example.test'), ('pat@example.test'), ('sam@example.test'), ('stranger@example.test') on conflict do nothing;
insert into public.members (email, role, added_by) values ('pat@example.test', 'member', 'test'), ('sam@example.test', 'member', 'test') on conflict do nothing;
delete from public.ai_usage;
update public.ai_settings set model = null, daily_limit = 300 where id = 'main';

select '== set-up';
select t.ok('settings row exists with the default limit of 300', (select daily_limit = 300 and model is null from public.ai_settings where id = 'main'));
select t.ok('settings can only ever hold one row', t.refused($$insert into public.ai_settings (id) values ('second')$$));

select '== the day rolls over at midnight in Chicago';
select t.ok('winter: 05:59 UTC is still the day before', public.ai_day('2026-01-15 05:59:59+00') = date '2026-01-14');
select t.ok('winter: 06:00 UTC starts the new day', public.ai_day('2026-01-15 06:00:00+00') = date '2026-01-15');
select t.ok('summer: 04:59 UTC is still the day before', public.ai_day('2026-07-15 04:59:59+00') = date '2026-07-14');
select t.ok('summer: 05:00 UTC starts the new day', public.ai_day('2026-07-15 05:00:00+00') = date '2026-07-15');
select t.ok('with no time given it is today in Chicago', public.ai_day() = (now() at time zone 'America/Chicago')::date);

select '== an anonymous visitor can do nothing';
set role anon;
select t.ok('anon cannot read settings', t.refused('select * from public.ai_settings'));
select t.ok('anon cannot change settings', t.refused('update public.ai_settings set daily_limit = 1'));
select t.ok('anon cannot read usage', t.refused('select * from public.ai_usage'));
select t.ok('anon cannot write usage', t.refused($$insert into public.ai_usage (day, email, model, requests) values (current_date, 'x@example.test', 'm', 1)$$));
select t.ok('anon cannot call ai_begin', t.refused($$select public.ai_begin('claude-opus-5-5')$$));
select t.ok('anon cannot call ai_finish', t.refused($$select public.ai_finish('claude-opus-5-5', 1, 1, 1, 1)$$));
select t.ok('anon cannot call ai_status', t.refused('select public.ai_status()'));
select t.ok('anon cannot call ai_usage_summary', t.refused('select public.ai_usage_summary(30)'));
select t.ok('anon cannot call ai_day', t.refused('select public.ai_day()'));
reset role;

select '== signed in but not on the team';
select t.act('stranger@example.test'); set role authenticated;
select t.ok('stranger sees no settings', (select count(*) = 0 from public.ai_settings));
select t.ok('stranger cannot change settings', t.changed('update public.ai_settings set daily_limit = 1') = 0);
select t.ok('stranger cannot add settings', t.refused($$insert into public.ai_settings (id, daily_limit) values ('main', 1) on conflict (id) do update set daily_limit = 1$$));
select t.ok('stranger: ai_begin says not on the team', public.ai_begin('claude-opus-5-5') = '{"allowed": false, "reason": "not_member", "limit": 0, "used": 0, "admin": false}'::jsonb);
select public.ai_finish('claude-opus-5-5', 10, 10, 10, 10);
select t.ok('stranger: ai_status says not on the team', public.ai_status() = '{"member": false, "admin": false, "limit": 0, "used": 0}'::jsonb);
select t.ok('stranger sees no usage', (select count(*) = 0 from public.ai_usage));
select t.ok('stranger gets an empty summary', public.ai_usage_summary(30) = '[]'::jsonb);
reset role;
select t.ok('nothing was counted for the stranger', (select count(*) = 0 from public.ai_usage));
select t.ok('settings untouched by the stranger', (select daily_limit = 300 from public.ai_settings));

select '== a sign-in with no email';
select set_config('request.jwt.claims', '{"role":"authenticated"}', false); set role authenticated;
select t.ok('no email: not on the team', (public.ai_begin('claude-opus-5-5') ->> 'reason') = 'not_member');
reset role;

select '== a regular team member';
select t.act('pat@example.test'); set role authenticated;
select t.ok('member can read settings', (select count(*) = 1 and max(daily_limit) = 300 from public.ai_settings));
select t.ok('member cannot change settings', t.changed('update public.ai_settings set daily_limit = 99999, model = ''x''') = 0);
select t.ok('member cannot add or replace settings', t.refused($$insert into public.ai_settings (id, daily_limit) values ('main', 9) on conflict (id) do update set daily_limit = 9$$));
select t.ok('member cannot delete settings', t.refused('delete from public.ai_settings'));
select t.ok('member: first request is allowed and counted', public.ai_begin('claude-opus-5-5') = '{"allowed": true, "reason": "ok", "limit": 300, "used": 1, "admin": false}'::jsonb);
select t.ok('member: ai_status shows it without counting', public.ai_status() = '{"member": true, "admin": false, "limit": 300, "used": 1}'::jsonb and public.ai_status() = '{"member": true, "admin": false, "limit": 300, "used": 1}'::jsonb);
select t.ok('member sees their own usage row', (select count(*) = 1 and max(requests) = 1 and max(email) = 'pat@example.test' from public.ai_usage));
select t.ok('member cannot insert usage', t.refused($$insert into public.ai_usage (day, email, model, requests) values (current_date, 'pat@example.test', 'x', 1)$$));
select t.ok('member cannot edit usage', t.refused('update public.ai_usage set requests = 0'));
select t.ok('member cannot delete usage', t.refused('delete from public.ai_usage'));
select public.ai_finish('claude-opus-5-5', 1200, 340, 5600, 78);
select t.ok('ai_finish adds the exact token counts', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, requests, finished) = (1200::bigint, 340::bigint, 5600::bigint, 78::bigint, 1, 1) from public.ai_usage));
select public.ai_finish('claude-opus-5-5', 999, 999, 999, 999);
select t.ok('a second ai_finish for the same request adds nothing', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, requests, finished) = (1200::bigint, 340::bigint, 5600::bigint, 78::bigint, 1, 1) from public.ai_usage));
select public.ai_finish('some-model-never-begun', 5, 5, 5, 5);
select t.ok('ai_finish never creates a row', (select count(*) = 1 from public.ai_usage));
reset role;

select '== abuse: numbers a caller might send to ai_finish';
select t.act('sam@example.test'); set role authenticated;
select public.ai_begin('claude-haiku-5-5');
select public.ai_finish('claude-haiku-5-5', -50000, -1, -7, -9);
select t.ok('negative numbers are ignored', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, requests, finished) = (0::bigint, 0::bigint, 0::bigint, 0::bigint, 1, 1) from public.ai_usage where email = 'sam@example.test'));
select public.ai_begin('claude-haiku-5-5');
select public.ai_finish('claude-haiku-5-5', 9223372036854775807, 9223372036854775807, 9223372036854775807, 9223372036854775807);
select t.ok('absurd numbers are capped', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) = (2000000::bigint, 200000::bigint, 2000000::bigint, 2000000::bigint) from public.ai_usage where email = 'sam@example.test'));
select t.ok('ai_finish never changes the request count', (select requests = 2 and finished = 2 from public.ai_usage where email = 'sam@example.test'));
select public.ai_begin('claude-haiku-5-5');
select public.ai_finish('claude-haiku-5-5', null, null, null, null);
select t.ok('missing numbers count as zero', (select (input_tokens, output_tokens, requests, finished) = (2000000::bigint, 200000::bigint, 3, 3) from public.ai_usage where email = 'sam@example.test'));
select public.ai_begin(repeat('x', 5000) || '; drop table public.members;');
select t.ok('a nonsense model name is filed under "other"', (select count(*) = 1 from public.ai_usage where email = 'sam@example.test' and model = 'other'));
select public.ai_begin(null);
select t.ok('a missing model name is filed under "other" too', (select requests = 2 from public.ai_usage where email = 'sam@example.test' and model = 'other'));
select t.ok('sam cannot see pat''s usage', (select count(*) = 0 from public.ai_usage where email <> 'sam@example.test'));
select t.ok('sam''s summary holds only sam', (select bool_and(e ->> 'email' = 'sam@example.test') and count(*) = 2 from jsonb_array_elements(public.ai_usage_summary(30)) e));
reset role;
select t.ok('pat''s numbers were not touched by sam', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, requests, finished) = (1200::bigint, 340::bigint, 5600::bigint, 78::bigint, 1, 1) from public.ai_usage where email = 'pat@example.test'));

select '== an email in capitals is the same person';
select t.act('Pat@Example.TEST'); set role authenticated;
select t.ok('capitals in the sign-in email still match', (public.ai_begin('claude-opus-5-5') ->> 'used') = '2');
reset role;
select t.ok('and count on the same row', (select requests = 2 from public.ai_usage where email = 'pat@example.test' and model = 'claude-opus-5-5'));

select '== an admin';
select t.act('owner@example.test'); set role authenticated;
select t.ok('admin sees everyone''s usage', (select count(distinct email) = 2 from public.ai_usage));
select t.ok('admin summary covers everyone', (select count(distinct e ->> 'email') = 2 from jsonb_array_elements(public.ai_usage_summary(30)) e));
select t.ok('admin summary adds up requests and today', (select (e ->> 'requests')::int = 2 and (e ->> 'requests_today')::int = 2 and (e ->> 'input_tokens')::int = 1200 from jsonb_array_elements(public.ai_usage_summary(30)) e where e ->> 'email' = 'pat@example.test'));
select t.ok('admin cannot write usage directly either', t.refused('update public.ai_usage set requests = 0'));
select t.ok('admin can change settings', t.changed($$update public.ai_settings set daily_limit = 5, model = 'claude-sonnet-5-5' where id = 'main'$$) = 1);
select t.ok('the app''s way of saving (insert or update) works for an admin', t.changed($$insert into public.ai_settings (id, model, daily_limit) values ('main', 'claude-haiku-5-5', 5) on conflict (id) do update set model = excluded.model, daily_limit = excluded.daily_limit$$) = 1);
select t.ok('settings record who changed them', (select updated_by = 'owner@example.test' and model = 'claude-haiku-5-5' and daily_limit = 5 from public.ai_settings));
select t.ok('a limit below zero is refused', t.refused('update public.ai_settings set daily_limit = -1'));
select t.ok('an enormous limit is refused', t.refused('update public.ai_settings set daily_limit = 10001'));
select t.ok('a nonsense model is refused', t.refused($$update public.ai_settings set model = 'DROP TABLE; --'$$));
select t.ok('admin cannot delete settings', t.refused('delete from public.ai_settings'));
select t.ok('admin: ai_begin reports admin', (public.ai_begin('claude-haiku-5-5') - 'used') = '{"allowed": true, "reason": "ok", "limit": 5, "admin": true}'::jsonb);
select t.ok('admin: ai_status reports admin', (public.ai_status() ->> 'admin') = 'true');
reset role;

select '== the daily limit (now 5 a day)';
select t.act('pat@example.test'); set role authenticated;
select t.ok('request 3 of 5 allowed', (public.ai_begin('claude-opus-5-5') ->> 'used') = '3');
select t.ok('request 4 of 5 allowed, on another model, counts toward the same limit', (public.ai_begin('claude-haiku-5-5') ->> 'used') = '4');
select t.ok('request 5 of 5 allowed', public.ai_begin('claude-opus-5-5') = '{"allowed": true, "reason": "ok", "limit": 5, "used": 5, "admin": false}'::jsonb);
select t.ok('request 6 is refused', public.ai_begin('claude-opus-5-5') = '{"allowed": false, "reason": "limit", "limit": 5, "used": 5, "admin": false}'::jsonb);
select t.ok('and refused on any model', (public.ai_begin('claude-haiku-5-5') ->> 'allowed') = 'false');
select t.ok('refused requests are not counted', (select sum(requests) = 5 from public.ai_usage));
select t.ok('ai_status shows the limit reached', public.ai_status() = '{"member": true, "admin": false, "limit": 5, "used": 5}'::jsonb);
reset role;

select '== a new day';
update public.ai_usage set day = day - 1 where email = 'pat@example.test';
select t.act('pat@example.test'); set role authenticated;
select t.ok('yesterday''s requests do not count today', public.ai_begin('claude-sonnet-5-5') = '{"allowed": true, "reason": "ok", "limit": 5, "used": 1, "admin": false}'::jsonb);
select t.ok('ai_status starts from the new day', (public.ai_status() ->> 'used') = '1');
-- A request on a model with a row only yesterday (began before midnight, finished after it).
reset role;
update public.ai_usage set requests = requests + 1 where email = 'pat@example.test' and model = 'claude-haiku-5-5';
select t.act('pat@example.test'); set role authenticated;
select public.ai_finish('claude-haiku-5-5', 11, 22, 33, 44);
select t.ok('a request that began before midnight is added to yesterday', (select (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) = (11::bigint, 22::bigint, 33::bigint, 44::bigint) and day = public.ai_day() - 1 from public.ai_usage where model = 'claude-haiku-5-5'));
select t.ok('the 30-day summary still includes yesterday', (select sum((e ->> 'requests')::int) = 7 and sum((e ->> 'requests_today')::int) = 1 from jsonb_array_elements(public.ai_usage_summary(30)) e));
select t.ok('a 1-day summary is today only', (select sum((e ->> 'requests')::int) = 1 from jsonb_array_elements(public.ai_usage_summary(1)) e));
reset role;

select '== a limit of zero pauses the assistant';
select t.act('owner@example.test'); set role authenticated;
update public.ai_settings set daily_limit = 0 where id = 'main';
select t.ok('nobody gets through at zero', public.ai_begin('claude-opus-5-5') = '{"allowed": false, "reason": "limit", "limit": 0, "used": 1, "admin": true}'::jsonb);
update public.ai_settings set daily_limit = 300, model = null where id = 'main';
reset role;

select '== someone removed from the team';
delete from public.members where email = 'sam@example.test';
select t.act('sam@example.test'); set role authenticated;
select t.ok('a removed person is refused', (public.ai_begin('claude-haiku-5-5') ->> 'reason') = 'not_member');
select t.ok('a removed person no longer sees their old usage', (select count(*) = 0 from public.ai_usage));
select public.ai_finish('other', 5, 5, 5, 5);
reset role;
select t.ok('and cannot add to it', (select sum(input_tokens) = 2000000 from public.ai_usage where email = 'sam@example.test'));

drop schema t cascade;
