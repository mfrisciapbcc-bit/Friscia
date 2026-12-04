#!/usr/bin/env bash
# Tests the assistant section of supabase/schema.sql on a local Postgres.
#
#   tests/relay/db/test-db.sh
#
# Needs psql and a Postgres 15+ it may create databases on. Defaults to
# localhost:54333 as user postgres; override with PGHOST / PGPORT / PGUSER.
# Prints one PASS or FAIL line per check and exits non-zero on any failure.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-54333}" PGUSER="${PGUSER:-postgres}"
OLD_SHA=8a04c3f      # what the owner's live database was last set up from
BASE_SHA=58bbcbb     # the version just before the assistant section was added
PREV_SHA=8a52261     # the first assistant section (ai_finish took a model name and no ticket)
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fails=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; fails=$((fails + 1)); }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (expected $3, got $2)"; fi; }
q() { psql -X -q -t -A -d "$1" -c "$2" 2>&1; }

fresh_db() {
  psql -X -q -d postgres -c "drop database if exists $1" -c "create database $1" >/dev/null 2>&1
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" -f "$HERE/supabase-stubs.sql" >/dev/null 2>&1
}
# Runs a schema file as the SQL Editor would: all of it, stopping at the first error.
run_schema() { psql -X -q -v ON_ERROR_STOP=1 -1 -d "$1" -f "$2" > "$TMP/out.txt" 2>&1; }
with_email() { sed 's/you@yourcompany\.com/owner@example.test/g' "$1" > "$2"; }

NEW="$ROOT/supabase/schema.sql"
with_email "$NEW" "$TMP/new-edited.sql"
git -C "$ROOT" show "$OLD_SHA:supabase/schema.sql" > "$TMP/old.sql" 2>/dev/null || true
git -C "$ROOT" show "$BASE_SHA:supabase/schema.sql" > "$TMP/base.sql" 2>/dev/null || true
git -C "$ROOT" show "$PREV_SHA:supabase/schema.sql" > "$TMP/prev.sql" 2>/dev/null || true
with_email "$TMP/old.sql" "$TMP/old-edited.sql"
with_email "$TMP/base.sql" "$TMP/base-edited.sql"
with_email "$TMP/prev.sql" "$TMP/prev-edited.sql"

assistant_ready() {
  q "$1" "select (select count(*) from public.ai_settings where id = 'main')
        || '/' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('ai_day', 'ai_model', 'ai_begin', 'ai_finish', 'ai_status', 'ai_usage_summary'))
        || '/' || (select count(*) from pg_policies where schemaname = 'public' and tablename in ('ai_settings', 'ai_usage', 'ai_tickets'))
        || '/' || (select count(*) from pg_tables where schemaname = 'public' and tablename in ('ai_settings', 'ai_usage', 'ai_tickets'))"
}

echo "== fresh install"
fresh_db assistant_fresh
if run_schema assistant_fresh "$NEW"; then fail "an unedited first run must stop and ask for the email"; else
  grep -q "Step 7: replace" "$TMP/out.txt" && pass "an unedited first run stops and asks for the email" || fail "unedited first run failed for another reason: $(head -3 "$TMP/out.txt")"
fi
check "the stopped run left nothing half-done" "$(q assistant_fresh "select count(*) from pg_tables where schemaname = 'public'")" "0"
if run_schema assistant_fresh "$TMP/new-edited.sql"; then pass "fresh install runs clean"; else fail "fresh install: $(head -5 "$TMP/out.txt")"; fi
check "fresh install: settings row, six functions, four policies, three tables" "$(assistant_ready assistant_fresh)" "1/6/4/3"
check "fresh install: the limit starts at 300 with no model chosen" "$(q assistant_fresh "select daily_limit || '/' || coalesce(model, 'none') from public.ai_settings")" "300/none"
check "fresh install: first admin is set" "$(q assistant_fresh "select string_agg(email || ':' || role, ',') from public.members")" "owner@example.test:admin"

echo "== running it again"
q assistant_fresh "insert into auth.users (email) values ('owner@example.test') on conflict do nothing; update public.ai_settings set daily_limit = 40, model = 'claude-haiku-5-5'; insert into public.ai_usage (day, email, model, requests) values (public.ai_day(), 'owner@example.test', 'claude-haiku-5-5', 7)" >/dev/null
if run_schema assistant_fresh "$NEW"; then pass "second run (nothing edited) runs clean"; else fail "second run: $(head -5 "$TMP/out.txt")"; fi
if run_schema assistant_fresh "$NEW"; then pass "third run runs clean"; else fail "third run: $(head -5 "$TMP/out.txt")"; fi
check "running again keeps the chosen settings" "$(q assistant_fresh "select model || '/' || daily_limit from public.ai_settings")" "claude-haiku-5-5/40"
check "running again keeps the usage counts" "$(q assistant_fresh "select requests from public.ai_usage")" "7"
check "running again keeps the admin and adds no placeholder" "$(q assistant_fresh "select string_agg(email || ':' || role, ',') from public.members")" "owner@example.test:admin"
check "running again leaves one settings row, six functions, four policies, three tables" "$(assistant_ready assistant_fresh)" "1/6/4/3"
check "no table is left open to anonymous visitors" "$(q assistant_fresh "select count(*) from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public' and table_name in ('ai_settings', 'ai_usage', 'ai_tickets')")" "0"
check "nobody but the database's own functions can touch the tickets" "$(q assistant_fresh "select count(*) from information_schema.role_table_grants where grantee in ('anon', 'authenticated', 'public') and table_schema = 'public' and table_name = 'ai_tickets'")" "0"
check "signed-in people get only read access to the usage table" "$(q assistant_fresh "select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where grantee = 'authenticated' and table_name = 'ai_usage'")" "SELECT"

upgrade_from() { # name, edited old schema
  local db="assistant_up_$1"
  if [ ! -s "$2" ]; then fail "upgrade from $1: could not read that version from git history"; return; fi
  fresh_db "$db"
  if run_schema "$db" "$2"; then pass "upgrade from $1: the older version installs"; else fail "upgrade from $1: older version failed: $(head -5 "$TMP/out.txt")"; return; fi
  if [ "$1" = prev ]; then
    check "upgrade from $1: it had the first assistant tables, without tickets" "$(q "$db" "select string_agg(tablename, ',' order by tablename) from pg_tables where schemaname = 'public' and tablename like 'ai_%'")" "ai_settings,ai_usage"
  else
    check "upgrade from $1: no assistant tables beforehand" "$(q "$db" "select count(*) from pg_tables where schemaname = 'public' and tablename like 'ai_%'")" "0"
  fi
  # Some life in the database before the update: a second admin, a member, an invite link, a project and an RFI.
  q "$db" "insert into auth.users (email) values ('owner@example.test'), ('second@example.test'), ('pat@example.test');
           insert into public.members (email, role, added_by) values ('second@example.test', 'admin', 'owner@example.test'), ('pat@example.test', 'member', 'invite link');
           insert into public.team_invite (id, code) values ('main', 'abcdefghijklmnopqrstuvwxyz');
           insert into public.projects (id, data) values ('p1', '{\"name\":\"Test job\"}');
           insert into public.records (id, project_id, tool, data) values ('r1', 'p1', 'rfis', '{\"number\":\"RFI-001\"}');
           insert into public.app_settings (id, data) values ('main', '{\"companyName\":\"Test Builders\"}');" >/dev/null
  local before; before="$(q "$db" "select (select count(*) from public.members) || '/' || (select count(*) from public.projects) || '/' || (select count(*) from public.records) || '/' || (select code from public.team_invite) || '/' || (select data ->> 'companyName' from public.app_settings)")"
  if run_schema "$db" "$NEW"; then pass "upgrade from $1: the new file runs as pasted, nothing edited"; else fail "upgrade from $1: $(head -5 "$TMP/out.txt")"; return; fi
  check "upgrade from $1: team, projects, items, invite link and company name are untouched" "$(q "$db" "select (select count(*) from public.members) || '/' || (select count(*) from public.projects) || '/' || (select count(*) from public.records) || '/' || (select code from public.team_invite) || '/' || (select data ->> 'companyName' from public.app_settings)")" "$before"
  check "upgrade from $1: admins are who they were" "$(q "$db" "select string_agg(email, ',' order by email) from public.members where role = 'admin'")" "owner@example.test,second@example.test"
  check "upgrade from $1: assistant is ready" "$(assistant_ready "$db")" "1/6/4/3"
  if run_schema "$db" "$NEW"; then pass "upgrade from $1: and it can be run again"; else fail "upgrade from $1, second run: $(head -5 "$TMP/out.txt")"; fi
  check "upgrade from $1: a member can use it straight away" "$(q "$db" "set role authenticated; select set_config('request.jwt.claims', '{\"email\":\"pat@example.test\"}', false); select public.ai_begin('claude-opus-5-5') ->> 'allowed'" | tail -1)" "true"
  check "upgrade from $1: only the ticketed ai_finish exists" "$(q "$db" "select string_agg(pg_get_function_identity_arguments(p.oid), ' | ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'ai_finish'")" "p_ticket uuid, p_input_tokens bigint, p_output_tokens bigint, p_cache_read_tokens bigint, p_cache_write_tokens bigint, p_answered boolean"
}

echo "== upgrading the owner's live version ($OLD_SHA)"
upgrade_from old "$TMP/old-edited.sql"
echo "== upgrading the version before this change ($BASE_SHA)"
upgrade_from base "$TMP/base-edited.sql"
echo "== upgrading the first assistant version ($PREV_SHA)"
upgrade_from prev "$TMP/prev-edited.sql"

echo "== access rules"
fresh_db assistant_rules
run_schema assistant_rules "$TMP/new-edited.sql" || fail "rules database: $(head -5 "$TMP/out.txt")"
psql -X -q -d assistant_rules -f "$HERE/access-test.sql" > "$TMP/rules.txt" 2>&1
grep -E "^(PASS|FAIL|==)" "$TMP/rules.txt"
fails=$((fails + $(grep -c "^FAIL" "$TMP/rules.txt")))
if grep -qE "ERROR|FATAL" "$TMP/rules.txt"; then fail "access-test.sql stopped early: $(grep -E "ERROR|FATAL" "$TMP/rules.txt" | head -3)"; fi
check "access-test.sql ran to the end" "$(grep -c "^PASS and cannot add to it" "$TMP/rules.txt")" "1"

echo "== the same rules on the upgraded database"
if [ -s "$TMP/old-edited.sql" ]; then
  psql -X -q -d assistant_up_old -f "$HERE/access-test.sql" > "$TMP/rules-up.txt" 2>&1
  check "every access rule also holds after upgrading" "$(grep -c "^FAIL" "$TMP/rules-up.txt")/$(grep -c "^PASS" "$TMP/rules-up.txt")" "0/$(grep -c "^PASS" "$TMP/rules.txt")"
fi

echo "== 50 requests at the same moment against a limit of 20"
q assistant_rules "delete from public.ai_usage; update public.ai_settings set daily_limit = 20; insert into public.members (email, role, added_by) values ('sam@example.test', 'member', 'test') on conflict do nothing" >/dev/null
for i in $(seq 1 50); do
  model="claude-opus-5-5"; [ $((i % 3)) = 0 ] && model="claude-haiku-5-5"; [ $((i % 3)) = 1 ] && model="claude-sonnet-5-5"
  ( q assistant_rules "set role authenticated; select set_config('request.jwt.claims', '{\"email\":\"sam@example.test\"}', false); select public.ai_begin('$model') ->> 'reason'" | tail -1 > "$TMP/burst-$i.txt" ) &
done
# Someone else asking at the same moment must not be held up or miscounted.
( q assistant_rules "set role authenticated; select set_config('request.jwt.claims', '{\"email\":\"pat@example.test\"}', false); select public.ai_begin('claude-opus-5-5') ->> 'used'" | tail -1 > "$TMP/burst-other.txt" ) &
wait
check "exactly 20 of the 50 got through" "$(cat "$TMP"/burst-[0-9]*.txt | grep -c '^ok$')" "20"
check "the other 30 were told they hit the limit" "$(cat "$TMP"/burst-[0-9]*.txt | grep -c '^limit$')" "30"
check "the count in the database is exactly 20" "$(q assistant_rules "select sum(requests) from public.ai_usage where email = 'sam@example.test'")" "20"
check "the count is spread over the three models" "$(q assistant_rules "select count(*) from public.ai_usage where email = 'sam@example.test'")" "3"
check "a different person asking at the same moment is counted separately" "$(cat "$TMP/burst-other.txt")" "1"

echo "== 50 finished requests reported at the same moment"
q assistant_rules "delete from public.ai_usage; delete from public.ai_tickets; update public.ai_settings set daily_limit = 300" >/dev/null
for i in $(seq 1 50); do q assistant_rules "set role authenticated; select set_config('request.jwt.claims', '{\"email\":\"sam@example.test\"}', false); select public.ai_begin('claude-opus-5-5') ->> 'ticket'" | tail -1 > "$TMP/ticket-$i.txt"; done
# Each of the 50 tickets reported once, and ten of them a second time, all at the same moment.
for i in $(seq 1 60); do
  n=$(( (i - 1) % 50 + 1 ))
  ( q assistant_rules "set role authenticated; select set_config('request.jwt.claims', '{\"email\":\"sam@example.test\"}', false); select public.ai_finish('$(cat "$TMP/ticket-$n.txt")', 100, 10, 1000, 1)" >/dev/null ) &
done
wait
check "every finished request is added once, and the 10 repeated reports are ignored" "$(q assistant_rules "select requests || '/' || finished || '/' || input_tokens || '/' || output_tokens || '/' || cache_read_tokens || '/' || cache_write_tokens from public.ai_usage")" "50/50/5000/500/50000/50"
check "and every ticket has been used up" "$(q assistant_rules "select count(*) from public.ai_tickets where email = 'sam@example.test'")" "0"

for db in assistant_fresh assistant_up_old assistant_up_base assistant_up_prev assistant_rules; do psql -X -q -d postgres -c "drop database if exists $db" >/dev/null 2>&1; done
echo
if [ "$fails" = 0 ]; then echo "DATABASE TESTS: all passed"; else echo "DATABASE TESTS: $fails failed"; exit 1; fi
