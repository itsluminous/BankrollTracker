-- Verification for supabase/migrations/20261209000000_purge_refresh_history.sql.
--
-- LOCAL, DISPOSABLE DATABASE ONLY. NEVER RUN THIS AGAINST ANY SUPABASE
-- PROJECT. It starts by running supabase/verify_20261205_paise_followup.sql,
-- which runs the first verify script: that one refuses any database that is
-- not an empty plain Postgres, then builds the schema with synthetic rows and
-- applies both earlier migrations. Every later section here runs in a
-- transaction that ends in ROLLBACK, apart from the synthetic seed and the
-- migration itself. Run it with psql only, from the repo root, in a fresh
-- container that has pg_cron installed and preloaded (it creates cluster-wide
-- roles). For example:
--
--   printf 'FROM postgres:16\nRUN apt-get update && apt-get install -y postgresql-16-cron\n' \
--     | docker build -t bankroll-verify-cron -
--   docker run --rm -d --name bankroll-verify -e POSTGRES_PASSWORD=verify \
--     -p 127.0.0.1:54329:5432 bankroll-verify-cron \
--     -c shared_preload_libraries=pg_cron -c cron.database_name=postgres
--   psql "postgresql://postgres:verify@127.0.0.1:54329/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/verify_20261209_purge_refresh_history.sql
--   docker stop bankroll-verify
--
-- What it does:
--   1. The paise verify script (schema, seed, both earlier migrations).
--   2. Synthetic refresh runs for two users, with explicit ages: old runs,
--      old retry chains, a parent kept by a young child (by either clock),
--      and a three-level chain.
--   3. Guards: plants a foreign key into refresh_runs, then a delete trigger
--      on refresh_steps; each time the migration must abort and change nothing.
--   4. Applies the migration, then checks, rolled back at the end: exactly the
--      expected runs and steps survive, no balance, deposit or config row
--      changed, the backup drop, the 10-day floor, the cron job, and that no
--      API role can execute the function.
-- Success ends with the line: PURGE VERIFY PASSED

\set ON_ERROR_STOP on

\i supabase/verify_20261205_paise_followup.sql

-- 2. Synthetic refresh history. All ids are made up. "old" means 30 days ago.
begin;

create temporary table purge_expect (id uuid primary key, survives boolean not null, label text not null) on commit preserve rows;

insert into public.refresh_runs (id, user_id, record_date, mode, parent_run_id, device, status, started_at, finished_at) values
  -- old full run: deleted
  ('d0000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'full', null, 'verify', 'done', now() - interval '30 days', now() - interval '30 days'),
  -- old full run with an old retry: both deleted
  ('d0000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'full', null, 'verify', 'partial', now() - interval '30 days', now() - interval '30 days'),
  ('d0000000-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'retry_failed', 'd0000000-0000-4000-8000-000000000002', 'verify', 'done', now() - interval '29 days', now() - interval '29 days'),
  -- old parent whose retry is young by started_at: both kept
  ('d0000000-0000-4000-8000-000000000004', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'full', null, 'verify', 'partial', now() - interval '30 days', now() - interval '30 days'),
  ('d0000000-0000-4000-8000-000000000005', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'retry_failed', 'd0000000-0000-4000-8000-000000000004', 'verify', 'done', now() - interval '1 day', now() - interval '1 day'),
  -- old parent whose retry is young only by record_date: both kept
  ('d0000000-0000-4000-8000-000000000006', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'full', null, 'verify', 'partial', now() - interval '30 days', now() - interval '30 days'),
  ('d0000000-0000-4000-8000-000000000007', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 2, 'retry_failed', 'd0000000-0000-4000-8000-000000000006', 'verify', 'done', now() - interval '30 days', now() - interval '30 days'),
  -- three levels, only the grandchild young: all kept
  ('d0000000-0000-4000-8000-000000000008', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'full', null, 'verify', 'partial', now() - interval '30 days', now() - interval '30 days'),
  ('d0000000-0000-4000-8000-000000000009', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'retry_failed', 'd0000000-0000-4000-8000-000000000008', 'verify', 'partial', now() - interval '29 days', now() - interval '29 days'),
  ('d0000000-0000-4000-8000-00000000000a', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 30, 'retry_failed', 'd0000000-0000-4000-8000-000000000009', 'verify', 'done', now() - interval '2 days', now() - interval '2 days'),
  -- 11 days old by both clocks: deleted; 9 days by both: kept
  ('d0000000-0000-4000-8000-00000000000b', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 11, 'full', null, 'verify', 'done', now() - interval '11 days', now() - interval '11 days'),
  ('d0000000-0000-4000-8000-00000000000c', 'aaaaaaaa-0000-4000-8000-000000000001', current_date - 9, 'full', null, 'verify', 'done', now() - interval '9 days', now() - interval '9 days'),
  -- user B: an old run (deleted) and a young one (kept)
  ('e0000000-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', current_date - 30, 'full', null, 'verify', 'done', now() - interval '30 days', now() - interval '30 days'),
  ('e0000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', current_date - 1, 'full', null, 'verify', 'done', now() - interval '1 day', now() - interval '1 day');

insert into purge_expect (id, survives, label) values
  ('d0000000-0000-4000-8000-000000000001', false, 'old full run'),
  ('d0000000-0000-4000-8000-000000000002', false, 'old parent of an old retry'),
  ('d0000000-0000-4000-8000-000000000003', false, 'old retry'),
  ('d0000000-0000-4000-8000-000000000004', true, 'old parent of a retry young by started_at'),
  ('d0000000-0000-4000-8000-000000000005', true, 'retry young by started_at'),
  ('d0000000-0000-4000-8000-000000000006', true, 'old parent of a retry young by record_date'),
  ('d0000000-0000-4000-8000-000000000007', true, 'retry young by record_date'),
  ('d0000000-0000-4000-8000-000000000008', true, 'old grandparent of a young run'),
  ('d0000000-0000-4000-8000-000000000009', true, 'old parent of a young run'),
  ('d0000000-0000-4000-8000-00000000000a', true, 'young grandchild'),
  ('d0000000-0000-4000-8000-00000000000b', false, '11 days old'),
  ('d0000000-0000-4000-8000-00000000000c', true, '9 days old'),
  ('e0000000-0000-4000-8000-000000000001', false, 'user B old run'),
  ('e0000000-0000-4000-8000-000000000002', true, 'user B young run');

-- One login step per run, so the cascade to refresh_steps is checked too.
insert into public.refresh_steps (id, user_id, run_id, step_order, bank_login_id, kind, status)
select md5('step:' || r.id::text)::uuid, r.user_id, r.id, 0,
       case when r.user_id = 'aaaaaaaa-0000-4000-8000-000000000001'
            then 'aaaa1111-0000-4000-8000-0000000000a1'::uuid else 'bbbb1111-0000-4000-8000-0000000000b1'::uuid end,
       'login', 'done'
from public.refresh_runs r join purge_expect e on e.id = r.id;

-- Each retry's step names its parent's step (retry_of), as real retries do.
update public.refresh_steps s
set retry_of = md5('step:' || r.parent_run_id::text)::uuid
from public.refresh_runs r join purge_expect e on e.id = r.id
where s.run_id = r.id and r.parent_run_id is not null;

create temporary table protected_counts on commit preserve rows as
select 'daily_records' as t, count(*) as n from public.daily_records
union all select 'accounts', count(*) from public.accounts
union all select 'fixed_deposits', count(*) from public.fixed_deposits
union all select 'vault_keys', count(*) from public.vault_keys
union all select 'bank_logins', count(*) from public.bank_logins
union all select 'bank_accounts', count(*) from public.bank_accounts
union all select 'backup_20261205_daily_records', count(*) from public.backup_20261205_daily_records
union all select 'backup_20261205_accounts', count(*) from public.backup_20261205_accounts
union all select 'backup_20261205_fixed_deposits', count(*) from public.backup_20261205_fixed_deposits
union all select 'backup_paise_20261205_accounts', count(*) from public.backup_paise_20261205_accounts
union all select 'backup_paise_20261205_fixed_deposits', count(*) from public.backup_paise_20261205_fixed_deposits;

create temporary table protected_rows on commit preserve rows as
select * from (values
  ('daily_records', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.daily_records x)),
  ('accounts', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.accounts x)),
  ('fixed_deposits', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.fixed_deposits x)),
  ('vault_keys', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.vault_keys x)),
  ('bank_logins', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.bank_logins x)),
  ('bank_accounts', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.bank_accounts x)),
  ('backup_20261205_daily_records', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_daily_records x)),
  ('backup_20261205_accounts', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_accounts x)),
  ('backup_20261205_fixed_deposits', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_fixed_deposits x)),
  ('backup_paise_20261205_accounts', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_paise_20261205_accounts x)),
  ('backup_paise_20261205_fixed_deposits', (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_paise_20261205_fixed_deposits x))
) as h(t, hash);

commit;

-- 3. Guard: a foreign key from another table into refresh_runs must stop the migration.
\echo '== guard test: expect the error "another table has a foreign key to refresh_runs", then ROLLBACK'
begin;
create table public.zz_purge_guard (run_id uuid references public.refresh_runs(id) on delete cascade);
\set ON_ERROR_STOP off
\i supabase/migrations/20261209000000_purge_refresh_history.sql
\set ON_ERROR_STOP on
rollback;

do $$
begin
  if to_regprocedure('public.purge_refresh_history(integer)') is not null
     or to_regclass('public.zz_purge_guard') is not null
     or to_regclass('public.backup_paise_20261205_refresh_steps') is null then
    raise exception 'FAIL guard: the aborted migration changed something';
  end if;
  raise notice 'PASS guard: migration aborted on a foreign key into refresh_runs and the database is unchanged';
end
$$;

\echo '== trigger guard test: expect the error "a trigger fires on deletes", then ROLLBACK'
begin;
create function public.zz_purge_guard_fn() returns trigger language plpgsql as $$ begin return old; end $$;
create trigger zz_purge_guard_trg after delete on public.refresh_steps for each row execute function public.zz_purge_guard_fn();
\set ON_ERROR_STOP off
\i supabase/migrations/20261209000000_purge_refresh_history.sql
\set ON_ERROR_STOP on
rollback;

do $$
begin
  if to_regprocedure('public.purge_refresh_history(integer)') is not null
     or to_regprocedure('public.zz_purge_guard_fn()') is not null
     or to_regclass('public.backup_paise_20261205_refresh_steps') is null then
    raise exception 'FAIL trigger guard: the aborted migration changed something';
  end if;
  raise notice 'PASS trigger guard: migration aborted on a delete trigger and the database is unchanged';
end
$$;

\echo '== applying the migration'
\i supabase/migrations/20261209000000_purge_refresh_history.sql

-- 4. Checks. Everything below is rolled back.
begin;

do $$
declare
  v jsonb;
  v_bad text;
begin
  -- The job is scheduled once, nightly, keeping 10 days.
  if (select count(*) from cron.job where jobname = 'purge-refresh-history'
        and schedule = '30 21 * * *' and command = 'select public.purge_refresh_history(10)') <> 1 then
    raise exception 'FAIL cron: the purge-refresh-history job is missing or wrong';
  end if;

  -- The backup drop took exactly the one table.
  if to_regclass('public.backup_paise_20261205_refresh_steps') is not null then
    raise exception 'FAIL drop: backup_paise_20261205_refresh_steps is still there';
  end if;

  -- No API role may execute the function.
  if has_function_privilege('anon', 'public.purge_refresh_history(integer)', 'execute')
     or has_function_privilege('authenticated', 'public.purge_refresh_history(integer)', 'execute')
     or has_function_privilege('service_role', 'public.purge_refresh_history(integer)', 'execute') then
    raise exception 'FAIL grants: an API role can execute purge_refresh_history';
  end if;

  -- The 10-day floor.
  begin
    perform public.purge_refresh_history(9);
    raise exception 'FAIL floor: a keep period of 9 days was accepted';
  exception when invalid_parameter_value then null;
  end;

  -- The purge itself, as the job runs it.
  v := public.purge_refresh_history(10);
  raise notice 'purge returned %', v;
  if v is distinct from '{"runs_deleted": 5}'::jsonb then
    raise exception 'FAIL count: expected {"runs_deleted": 5}, got %', v;
  end if;

  select string_agg(e.label || case when e.survives then ' (should survive)' else ' (should be deleted)' end, '; ')
  into v_bad
  from purge_expect e
  where e.survives <> exists (select 1 from public.refresh_runs r where r.id = e.id);
  if v_bad is not null then
    raise exception 'FAIL runs: %', v_bad;
  end if;

  if exists (select 1 from public.refresh_steps s join purge_expect e on e.id = s.run_id where not e.survives) then
    raise exception 'FAIL steps: a deleted run left steps behind';
  end if;
  if (select count(*) from public.refresh_steps s join purge_expect e on e.id = s.run_id where e.survives)
     <> (select count(*) from purge_expect where survives) then
    raise exception 'FAIL steps: a kept run lost its step';
  end if;

  -- Kept retry steps still name their kept parent's step.
  if (select count(*) from public.refresh_steps s join purge_expect e on e.id = s.run_id
      where e.survives and s.retry_of is not null) <> 4 then
    raise exception 'FAIL retry_of: kept retry steps lost their link to the kept parent step';
  end if;

  -- No balance, deposit or configuration row changed.
  select string_agg(c.t, ', ') into v_bad
  from protected_counts c
  where c.n <> case c.t
    when 'daily_records' then (select count(*) from public.daily_records)
    when 'accounts' then (select count(*) from public.accounts)
    when 'fixed_deposits' then (select count(*) from public.fixed_deposits)
    when 'vault_keys' then (select count(*) from public.vault_keys)
    when 'bank_logins' then (select count(*) from public.bank_logins)
    when 'bank_accounts' then (select count(*) from public.bank_accounts)
    when 'backup_20261205_daily_records' then (select count(*) from public.backup_20261205_daily_records)
    when 'backup_20261205_accounts' then (select count(*) from public.backup_20261205_accounts)
    when 'backup_20261205_fixed_deposits' then (select count(*) from public.backup_20261205_fixed_deposits)
    when 'backup_paise_20261205_accounts' then (select count(*) from public.backup_paise_20261205_accounts)
    when 'backup_paise_20261205_fixed_deposits' then (select count(*) from public.backup_paise_20261205_fixed_deposits)
  end;
  if v_bad is not null then
    raise exception 'FAIL protected: row counts changed in %', v_bad;
  end if;
  select string_agg(h.t, ', ') into v_bad
  from protected_rows h
  where h.hash is distinct from case h.t
    when 'daily_records' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.daily_records x)
    when 'accounts' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.accounts x)
    when 'fixed_deposits' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.fixed_deposits x)
    when 'vault_keys' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.vault_keys x)
    when 'bank_logins' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.bank_logins x)
    when 'bank_accounts' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.bank_accounts x)
    when 'backup_20261205_daily_records' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_daily_records x)
    when 'backup_20261205_accounts' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_accounts x)
    when 'backup_20261205_fixed_deposits' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_20261205_fixed_deposits x)
    when 'backup_paise_20261205_accounts' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_paise_20261205_accounts x)
    when 'backup_paise_20261205_fixed_deposits' then (select md5(coalesce(string_agg(x::text, ',' order by x::text), '')) from public.backup_paise_20261205_fixed_deposits x)
  end;
  if v_bad is not null then
    raise exception 'FAIL protected: rows changed in %', v_bad;
  end if;

  -- A second run deletes nothing more.
  v := public.purge_refresh_history(10);
  if (v ->> 'runs_deleted')::integer <> 0 then
    raise exception 'FAIL repeat: a second purge deleted % runs', v ->> 'runs_deleted';
  end if;

  raise notice 'PASS purge: expected runs and steps deleted, everything else unchanged';
end
$$;

rollback;

-- No API role can run it, even for its own rows.
begin;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role anon;
do $$ begin
  perform public.purge_refresh_history(10);
  raise exception 'FAIL grants: anon ran purge_refresh_history';
exception when insufficient_privilege then raise notice 'PASS grants: anon cannot run purge_refresh_history';
end $$;
reset role;
set local role authenticated;
do $$ begin
  perform public.purge_refresh_history(10);
  raise exception 'FAIL grants: authenticated ran purge_refresh_history';
exception when insufficient_privilege then raise notice 'PASS grants: authenticated cannot run purge_refresh_history';
end $$;
reset role;
set local role service_role;
do $$ begin
  perform public.purge_refresh_history(10);
  raise exception 'FAIL grants: service_role ran purge_refresh_history';
exception when insufficient_privilege then raise notice 'PASS grants: service_role cannot run purge_refresh_history';
end $$;
rollback;

\echo 'PURGE VERIFY PASSED'
