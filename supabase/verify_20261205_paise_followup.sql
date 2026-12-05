-- Verification for supabase/migrations/20261205120000_paise_followup.sql.
--
-- LOCAL, DISPOSABLE DATABASE ONLY. NEVER RUN THIS AGAINST ANY SUPABASE
-- PROJECT. It starts by running supabase/verify_20261205_bank_refresh.sql,
-- which refuses any database that is not an empty plain Postgres, builds the
-- original schema with synthetic rows, applies the first migration and checks
-- it. Every later section here runs in a transaction that ends in ROLLBACK,
-- apart from the synthetic seed and the migration itself. Run it with psql
-- only, from the repo root, in a fresh container (it creates cluster-wide
-- roles):
--
--   docker run --rm -d --name bankroll-verify -e POSTGRES_PASSWORD=verify \
--     -p 127.0.0.1:54329:5432 postgres:16
--   psql "postgresql://postgres:verify@127.0.0.1:54329/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/verify_20261205_paise_followup.sql
--   docker stop bankroll-verify
--
-- What it does:
--   1. The first migration's verify script (schema, seed, first migration).
--   2. More synthetic rows written after the first migration: logins,
--      accounts with negative, zero and the largest allowed balances, a full
--      run and a retry run with steps.
--   3. BEFORE: shows the defect this migration repairs (the first schema
--      refuses a balance with paise).
--   4. Guard: an amount too large for paise; the migration must abort and
--      change nothing. Then the real run, and a second run that must refuse.
--   5. Checks, rolled back at the end: exact paise conversion, old columns
--      unchanged, the deployed app's write shapes, new paise writes, the RPC,
--      step order and retry_of, the login cap rules, RLS and grants.
-- Success ends with the line: PAISE VERIFY PASSED

\set ON_ERROR_STOP on

\i supabase/verify_20261205_bank_refresh.sql

-- 2. Synthetic rows written after the first migration. All names and numbers are made up.
begin;

insert into public.bank_logins (id, user_id, bank, holder_name, username_ct, username_iv, password_ct, password_iv, login_mode, sort_order) values
  ('aaaa1111-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001', 'PNB', 'Synthetic A',
   decode(repeat('11', 17), 'hex'), decode(repeat('12', 12), 'hex'), decode(repeat('13', 17), 'hex'), decode(repeat('14', 12), 'hex'), 'auto', 1),
  ('aaaa1111-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000001', 'HDFC', 'Synthetic A',
   decode(repeat('21', 17), 'hex'), decode(repeat('22', 12), 'hex'), decode(repeat('23', 17), 'hex'), decode(repeat('24', 12), 'hex'), 'autofill', 0),
  ('bbbb1111-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000002', 'PNB', 'Synthetic B',
   decode(repeat('31', 17), 'hex'), decode(repeat('32', 12), 'hex'), decode(repeat('33', 17), 'hex'), decode(repeat('34', 12), 'hex'), 'auto', 0);

insert into public.bank_accounts (id, user_id, bank_login_id, kind, account_last4, has_fds) values
  ('aaaa2222-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-0000000000a1', 'savings', '1234', true),
  ('aaaa2222-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-0000000000a2', 'current', '5678', false),
  ('bbbb2222-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbb1111-0000-4000-8000-0000000000b1', 'savings', '1234', false);

insert into public.accounts (id, daily_record_id, user_id, holder_name, bank_name, account_number, balance) values
  ('a2000000-0000-4000-8000-0000000000e1', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'NEGBANK', '00004444', -2500),
  ('a2000000-0000-4000-8000-0000000000e2', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'ZEROBANK', '00005555', 0),
  ('a2000000-0000-4000-8000-0000000000e3', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'BIGBANK', '00006666', 92233720368547758),
  ('a2000000-0000-4000-8000-0000000000e4', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'MINBANK', '00007777', -92233720368547758);

insert into public.fixed_deposits (id, account_id, user_id, principal, maturity_date) values
  ('a3000000-0000-4000-8000-0000000000e1', 'a2000000-0000-4000-8000-0000000000e3', 'aaaaaaaa-0000-4000-8000-000000000001', 92233720368547758, '2027-05-01'),
  ('a3000000-0000-4000-8000-0000000000e2', 'a2000000-0000-4000-8000-0000000000e2', 'aaaaaaaa-0000-4000-8000-000000000001', 0, '2027-05-02');

-- A full run (steps inserted out of plan order) and a retry run for A; one run for B.
insert into public.refresh_runs (id, user_id, record_date, mode, parent_run_id, device, status) values
  ('aaaa3333-0000-4000-8000-0000000000a1', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-12-04', 'full', null, 'verify', 'partial'),
  ('aaaa3333-0000-4000-8000-0000000000a2', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-12-04', 'retry_failed', 'aaaa3333-0000-4000-8000-0000000000a1', 'verify', 'running'),
  ('bbbb3333-0000-4000-8000-0000000000b1', 'bbbbbbbb-0000-4000-8000-000000000002', '2026-12-04', 'full', null, 'verify', 'done');

insert into public.refresh_steps (id, user_id, run_id, bank_login_id, bank_account_id, kind, status, error_code) values
  ('aaaa4444-0000-4000-8000-000000000005', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa1111-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000a1', 'fds', 'failed', 'otp_timeout'),
  ('aaaa4444-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa1111-0000-4000-8000-0000000000a2', null, 'login', 'done', null),
  ('aaaa4444-0000-4000-8000-000000000004', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa1111-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000a1', 'balance', 'done', null),
  ('aaaa4444-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa1111-0000-4000-8000-0000000000a1', null, 'login', 'done', null),
  ('aaaa4444-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a1', 'aaaa1111-0000-4000-8000-0000000000a2', 'aaaa2222-0000-4000-8000-0000000000a2', 'balance', 'done', null),
  ('aaaa4444-0000-4000-8000-000000000006', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a1', null, 'login', 'pending', null),
  ('aaaa4444-0000-4000-8000-000000000007', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000a1', 'fds', 'pending', null),
  ('bbbb4444-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbb3333-0000-4000-8000-0000000000b1', 'bbbb1111-0000-4000-8000-0000000000b1', null, 'login', 'done', null);

-- Snapshots of every column the deployed app and the first migration know.
create temp table pre_accounts as select * from public.accounts;
create temp table pre_fixed_deposits as select * from public.fixed_deposits;
create temp table pre_refresh_steps as select * from public.refresh_steps;
create temp table pre_bank_logins as select * from public.bank_logins;

commit;

\echo '== seeded after the first migration:'
select (select count(*) from public.accounts) as accounts, (select count(*) from public.fixed_deposits) as fixed_deposits,
       (select count(*) from public.refresh_steps) as refresh_steps, (select count(*) from public.bank_logins) as bank_logins;

-- 3. BEFORE: the defect. A PNB balance keeps paise (123456.78); the first
-- schema's function and column take whole rupees only.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance":123456.78}]'::jsonb);
    raise exception 'unexpected: the first schema accepted a balance with paise';
  exception when invalid_parameter_value then
    raise notice 'BEFORE (defect): upsert_daily_snapshot refuses balance 123456.78: %', sqlerrm;
  end;
  begin
    insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
    values ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'PNBTEST', '00008888', 123456.78);
    if (select balance from public.accounts where account_number = '00008888') = 123457 then
      raise notice 'BEFORE (defect): the accounts column stores 123456.78 as 123457 (paise lost)';
    end if;
  end;
end
$$;
rollback;

-- 4. Guard. An amount that does not fit in paise: the migration must stop at
-- its guard; its final COMMIT then rolls the whole open transaction back.
-- Expect a WARNING about an open transaction, ERROR "paise migration aborted:
-- 1 accounts rows and 0 fixed_deposits rows ...", "current transaction is
-- aborted" errors for the remaining statements, then ROLLBACK.
\echo '== guard test: expect the errors described above'
begin;
insert into public.accounts (id, daily_record_id, user_id, holder_name, bank_name, account_number, balance) values
  ('c2000000-0000-4000-8000-0000000000f1', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Too big', 'BIGBANK', '99998888', 92233720368547759);
\set ON_ERROR_STOP off
\i supabase/migrations/20261205120000_paise_followup.sql
\set ON_ERROR_STOP on
rollback;

do $$
begin
  if to_regclass('public.backup_paise_20261205_accounts') is not null
     or exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'accounts' and column_name = 'balance_paise') then
    raise exception 'FAIL guard: the aborted migration left objects behind';
  end if;
  if exists (select 1 from public.accounts where account_number = '99998888') then
    raise exception 'FAIL guard: the test row is still present';
  end if;
  raise notice 'PASS guard: migration aborted on an amount too large for paise and the database is unchanged';
end
$$;

\echo '== applying the migration'
\i supabase/migrations/20261205120000_paise_followup.sql

\echo '== second apply: expect ERROR "paise migration is already applied", then ROLLBACK'
begin;
\set ON_ERROR_STOP off
\i supabase/migrations/20261205120000_paise_followup.sql
\set ON_ERROR_STOP on
rollback;

begin;

-- 5a. Exact conversion, old columns unchanged.
do $$
declare
  v bigint;
begin
  if (select count(*) from public.accounts) <> (select count(*) from pre_accounts)
     or (select count(*) from public.fixed_deposits) <> (select count(*) from pre_fixed_deposits)
     or (select count(*) from public.refresh_steps) <> (select count(*) from pre_refresh_steps)
     or (select count(*) from public.bank_logins) <> (select count(*) from pre_bank_logins) then
    raise exception 'FAIL survive: row counts changed';
  end if;
  select count(*) into v from (
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at, bank_account_id, source, refreshed_at from pre_accounts
    except
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at, bank_account_id, source, refreshed_at from public.accounts) m;
  if v <> 0 then raise exception 'FAIL survive: % accounts rows changed in an old column', v; end if;
  select count(*) into v from (
    select * from pre_fixed_deposits
    except
    select id, account_id, user_id, principal, maturity_date, created_at from public.fixed_deposits) m;
  if v <> 0 then raise exception 'FAIL survive: % fixed_deposits rows changed in an old column', v; end if;
  select count(*) into v from (
    select * from pre_refresh_steps
    except
    select id, user_id, run_id, bank_login_id, bank_account_id, kind, status, error_code, started_at, finished_at from public.refresh_steps) m;
  if v <> 0 then raise exception 'FAIL survive: % refresh_steps rows changed in an old column', v; end if;
  select count(*) into v from (
    select * from pre_bank_logins
    except
    select id, user_id, bank, holder_name, username_ct, username_iv, password_ct, password_iv, login_mode, sort_order, created_at from public.bank_logins) m;
  if v <> 0 then raise exception 'FAIL survive: % bank_logins rows changed in an old column', v; end if;
  if exists (select 1 from public.bank_logins where login_mode_cap is not null or login_cap_reason is not null
             or login_cap_set_at is not null or login_cap_blocked_until is not null) then
    raise exception 'FAIL survive: an existing login got a cap';
  end if;
  raise notice 'PASS survive: % accounts, % fixed_deposits, % refresh_steps, % bank_logins rows kept with old columns unchanged',
    (select count(*) from public.accounts), (select count(*) from public.fixed_deposits),
    (select count(*) from public.refresh_steps), (select count(*) from public.bank_logins);

  select count(*) into v from public.accounts a join pre_accounts p using (id)
  where a.balance_paise::numeric <> p.balance::numeric * 100;
  if v <> 0 then raise exception 'FAIL paise: % accounts rows are not exactly 100 times their rupees', v; end if;
  select count(*) into v from public.fixed_deposits f join pre_fixed_deposits p using (id)
  where f.principal_paise::numeric <> p.principal::numeric * 100;
  if v <> 0 then raise exception 'FAIL paise: % fixed_deposits rows are not exactly 100 times their rupees', v; end if;
  if (select balance_paise from public.accounts where id = 'a2000000-0000-4000-8000-0000000000e3') <> 9223372036854775800
     or (select balance_paise from public.accounts where id = 'a2000000-0000-4000-8000-0000000000e4') <> -9223372036854775800
     or (select balance_paise from public.accounts where id = 'a2000000-0000-4000-8000-0000000000e1') <> -250000
     or (select principal_paise from public.fixed_deposits where id = 'a3000000-0000-4000-8000-0000000000e1') <> 9223372036854775800 then
    raise exception 'FAIL paise: an edge amount was not converted exactly';
  end if;
  raise notice 'PASS paise: every existing amount is exactly 100 times its rupees (incl. -2500, 0 and +/-92233720368547758 rupees)';
end
$$;

-- 5b. Existing steps got an order close to the engine's plan; the order is unique per run.
do $$
declare
  v_order text;
begin
  select string_agg(right(id::text, 1), ',' order by step_order) into v_order
  from public.refresh_steps where run_id = 'aaaa3333-0000-4000-8000-0000000000a1';
  -- HDFC login (sort_order 0): login 1, balance 2; PNB login (sort_order 1): login 3, balance 4, fds 5.
  if v_order <> '1,2,3,4,5' then
    raise exception 'FAIL order: existing steps were ordered %', v_order;
  end if;
  if exists (select 1 from public.refresh_steps group by run_id, step_order having count(*) > 1)
     or exists (select 1 from public.refresh_steps where retry_of is not null) then
    raise exception 'FAIL order: duplicate order in a run, or a retry_of was invented';
  end if;
  raise notice 'PASS order: existing steps ordered by login, login step first, balance before fds; no retry_of invented';
end
$$;

-- 5c. Grants and structure.
do $$
begin
  if (select count(*) from pg_constraint where contype = 'f'
      and conrelid in ('public.accounts'::regclass, 'public.fixed_deposits'::regclass)
      and confrelid in ('public.daily_records'::regclass, 'public.accounts'::regclass)) <> 2 then
    raise exception 'FAIL embed: the foreign keys between the embedded tables changed';
  end if;
  if has_function_privilege('anon', 'public.upsert_daily_snapshot(date,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.upsert_daily_snapshot(date,jsonb)', 'execute') then
    raise exception 'FAIL grants: upsert_daily_snapshot grants changed';
  end if;
  if exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r(role),
             unnest(array['backup_paise_20261205_accounts', 'backup_paise_20261205_fixed_deposits', 'backup_paise_20261205_refresh_steps']) t(name),
             unnest(array['select', 'insert', 'update', 'delete']) p(priv)
             where has_table_privilege(r.role, 'public.' || t.name, p.priv))
     or exists (select 1 from pg_class where relname like 'backup_paise_20261205_%' and not relrowsecurity) then
    raise exception 'FAIL grants: an API role can use a backup table, or one has RLS off';
  end if;
  raise notice 'PASS grants: embedded selects unchanged, RPC grants kept, backups closed to every API role';
end
$$;

-- 5d. The deployed app's write shapes (whole rupees only), as user A.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  v_id uuid;
begin
  insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
  values ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'APPBANK', '10101010', 4321)
  returning id into v_id;
  if (select balance_paise from public.accounts where id = v_id) <> 432100 then
    raise exception 'FAIL app: an insert of whole rupees did not fill balance_paise';
  end if;
  insert into public.fixed_deposits (account_id, user_id, principal, maturity_date)
  values (v_id, 'aaaaaaaa-0000-4000-8000-000000000001', 777, '2027-07-07');
  if (select principal_paise from public.fixed_deposits where account_id = v_id) <> 77700 then
    raise exception 'FAIL app: an FD insert of whole rupees did not fill principal_paise';
  end if;
  update public.accounts set balance = 4400 where id = v_id;
  update public.fixed_deposits set principal = 800 where account_id = v_id;
  if (select balance_paise from public.accounts where id = v_id) <> 440000
     or (select principal_paise from public.fixed_deposits where account_id = v_id) <> 80000 then
    raise exception 'FAIL app: an update of whole rupees did not follow into paise';
  end if;
  update public.accounts set holder_name = 'Synthetic A renamed' where id = v_id;
  if (select balance from public.accounts where id = v_id) <> 4400 then
    raise exception 'FAIL app: an update of another column changed the balance';
  end if;
  -- The app's re-save of a day: delete the children, then insert again.
  delete from public.fixed_deposits where account_id = v_id;
  delete from public.accounts where id = v_id;
  insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
  values ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'APPBANK', '10101010', 4500);
  if (select balance_paise from public.accounts where account_number = '10101010') <> 450000 then
    raise exception 'FAIL app: re-save did not fill balance_paise';
  end if;
  raise notice 'PASS app: whole-rupee inserts, updates and re-saves keep the paise columns in step';
end
$$;

-- 5e. Paise writes (new code), as user A.
do $$
declare
  v_id uuid;
  r record;
begin
  for r in select * from (values
      (12345678::bigint, 123457::bigint), (12345650, 123457), (12345649, 123456), (-12345650, -123457),
      (49, 0), (50, 1), (-49, 0), (-50, -1), (0, 0), (100, 1), (-250005, -2500),
      (9223372036854775807, 92233720368547758), (-9223372036854775808, -92233720368547758)) t(paise, rupees)
  loop
    insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance_paise)
    values ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'PAISEBANK', r.paise::text, r.paise)
    returning id into v_id;
    if (select balance from public.accounts where id = v_id) <> r.rupees
       or (select balance_paise from public.accounts where id = v_id) <> r.paise then
      raise exception 'FAIL paise: % paise stored as % rupees, expected %', r.paise, (select balance from public.accounts where id = v_id), r.rupees;
    end if;
  end loop;
  raise notice 'PASS paise: paise-only inserts keep the paise exact and round the rupees half away from zero';

  update public.accounts set balance_paise = 9999 where id = v_id;
  if (select balance from public.accounts where id = v_id) <> 100 then
    raise exception 'FAIL paise: a paise-only update did not follow into rupees';
  end if;
  update public.accounts set balance_paise = 20000, balance = 200 where id = v_id;
  if (select balance_paise from public.accounts where id = v_id) <> 20000 then
    raise exception 'FAIL paise: a consistent two-column update was not kept';
  end if;
  -- An update cannot tell an unchanged value from one not written: when only
  -- the rupees change, it is a rupee write and the paise follow.
  update public.accounts set balance_paise = 20000, balance = 300 where id = v_id;
  if (select balance_paise from public.accounts where id = v_id) <> 30000 then
    raise exception 'FAIL paise: a rupee change with the paise left as they were did not set the paise';
  end if;
  begin
    update public.accounts set balance_paise = 40000, balance = 999 where id = v_id;
    raise exception 'FAIL paise: an inconsistent two-column update was accepted';
  exception when check_violation then
    raise notice 'PASS paise: an update that changes rupees and paise inconsistently is refused';
  end;
  begin
    insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance, balance_paise)
    values ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'PAISEBANK', 'x1', 5, 600);
    raise exception 'FAIL paise: an inconsistent two-column insert was accepted';
  exception when check_violation then
    raise notice 'PASS paise: an insert that sets rupees and paise inconsistently is refused';
  end;
  begin
    insert into public.fixed_deposits (account_id, user_id, principal_paise, maturity_date)
    values (v_id, 'aaaaaaaa-0000-4000-8000-000000000001', 5000050, '2027-08-08');
  end;
  if (select principal from public.fixed_deposits where account_id = v_id) <> 50001 then
    raise exception 'FAIL paise: a paise-only FD insert did not fill the rupees';
  end if;
  raise notice 'PASS paise: a paise-only FD insert fills principal (5000050 paise -> 50001 rupees)';
end
$$;

-- 5f. upsert_daily_snapshot in paise, as user A.
do $$
declare
  v_result jsonb;
  v_id uuid;
begin
  v_result := public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance_paise":12345678,
       "fds":[{"principal_paise":5000050,"maturity_date":"2027-06-01"}]}]'::jsonb);
  v_id := (v_result -> 'accounts' -> 0 ->> 'account_id')::uuid;
  if (select balance_paise from public.accounts where id = v_id) <> 12345678
     or (select balance from public.accounts where id = v_id) <> 123457
     or (select principal_paise from public.fixed_deposits where account_id = v_id) <> 5000050
     or (select source from public.accounts where id = v_id) <> 'refresh' then
    raise exception 'FAIL rpc: a paise snapshot was not stored exactly';
  end if;
  raise notice 'AFTER (repaired): upsert_daily_snapshot stores balance 123456.78 as 12345678 paise exactly';

  perform public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance_paise":-250005}]'::jsonb);
  if (select balance_paise from public.accounts where id = v_id) <> -250005
     or (select count(*) from public.fixed_deposits where account_id = v_id) <> 1 then
    raise exception 'FAIL rpc: an overdrawn paise balance was not stored, or FDs changed without an fds key';
  end if;

  perform public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance":1500,
       "fds":[{"principal":700,"maturity_date":"2027-06-01"}]}]'::jsonb);
  if (select balance_paise from public.accounts where id = v_id) <> 150000
     or (select principal_paise from public.fixed_deposits where account_id = v_id) <> 70000 then
    raise exception 'FAIL rpc: the first version''s whole-rupee keys no longer work';
  end if;
  raise notice 'PASS rpc: negative paise, and the first version''s whole-rupee keys, are stored';

  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance":1,"balance_paise":100}]'::jsonb);
    raise exception 'FAIL rpc: both balance keys were accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance_paise":1.5}]'::jsonb);
    raise exception 'FAIL rpc: a fractional paise value was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance_paise":1,
         "fds":[{"principal_paise":-1,"maturity_date":"2027-06-01"}]}]'::jsonb);
    raise exception 'FAIL rpc: a negative principal was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"PNBTEST","account_number":"00008888","balance":12345678901234567}]'::jsonb);
    raise exception 'FAIL rpc: a whole-rupee balance too large for paise was accepted';
  exception when invalid_parameter_value then null;
  end;
  if (select balance_paise from public.accounts where id = v_id) <> 150000 then
    raise exception 'FAIL rpc: a refused call changed the row';
  end if;
  raise notice 'PASS rpc: both keys, fractional paise, a negative principal and an oversized rupee value are refused';
end
$$;

-- 5g. Step order and retry_of, as user A.
do $$
begin
  update public.refresh_steps set retry_of = 'aaaa4444-0000-4000-8000-000000000003' where id = 'aaaa4444-0000-4000-8000-000000000006';
  update public.refresh_steps set retry_of = 'aaaa4444-0000-4000-8000-000000000005' where id = 'aaaa4444-0000-4000-8000-000000000007';
  raise notice 'PASS retry: a retry step can name the same step of the parent run';
  begin
    update public.refresh_steps set retry_of = 'aaaa4444-0000-4000-8000-000000000004' where id = 'aaaa4444-0000-4000-8000-000000000007';
    raise exception 'FAIL retry: a retry step named a different step (balance for fds)';
  exception when foreign_key_violation then null;
  end;
  begin
    update public.refresh_steps set retry_of = 'aaaa4444-0000-4000-8000-000000000003' where id = 'aaaa4444-0000-4000-8000-000000000001';
    raise exception 'FAIL retry: a step of a full run named a retry_of';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.refresh_steps (run_id, bank_login_id, kind, step_order)
    values ('aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a1', 'login', 0);
    raise exception 'FAIL order: two steps of a run share a position';
  exception when unique_violation then null;
  end;
  begin
    insert into public.refresh_steps (run_id, bank_login_id, kind)
    values ('aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a1', 'login');
    raise exception 'FAIL order: a step without a position was accepted';
  exception when not_null_violation then null;
  end;
  insert into public.refresh_steps (run_id, bank_login_id, bank_account_id, kind, step_order, retry_of)
  values ('aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a1', 'aaaa2222-0000-4000-8000-0000000000a1', 'balance', 2,
          'aaaa4444-0000-4000-8000-000000000004');
  raise notice 'PASS retry: wrong step, a full run, a shared position and a missing position are refused; a correct insert is kept';
end
$$;

-- 5h. Login cap rules, as user A.
do $$
begin
  update public.bank_logins
  set login_mode_cap = 'user_types', login_cap_reason = 'security_prompt', login_cap_set_at = now(),
      login_cap_blocked_until = now() + interval '7 days'
  where id = 'aaaa1111-0000-4000-8000-0000000000a1';
  raise notice 'PASS cap: the engine can lower a cap with a 7-day cool-off';
  begin
    update public.bank_logins set login_mode_cap = null, login_cap_blocked_until = null where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: a cap was lifted inside its cool-off';
  exception when sqlstate 'BR001' then null;
  end;
  begin
    update public.bank_logins set login_mode_cap = 'auto' where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: a cap was raised inside its cool-off';
  exception when sqlstate 'BR001' then null;
  end;
  begin
    update public.bank_logins set login_cap_blocked_until = now() + interval '1 day' where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: a cool-off was shortened';
  exception when sqlstate 'BR001' then null;
  end;
  begin
    update public.bank_logins set login_cap_blocked_until = now() + interval '31 days' where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: a cool-off beyond 30 days was accepted';
  exception when invalid_parameter_value then null;
  end;
  update public.bank_logins set login_cap_blocked_until = now() + interval '8 days' where id = 'aaaa1111-0000-4000-8000-0000000000a1';
  -- A client writes back the microsecond end it read, truncated to milliseconds or 1 ms low, many
  -- times: accepted, and the stored end does not move, so the slack cannot add up.
  for i in 1..5 loop
    update public.bank_logins set login_cap_blocked_until = date_trunc('milliseconds', login_cap_blocked_until)
    where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    update public.bank_logins set login_cap_blocked_until = date_trunc('milliseconds', login_cap_blocked_until) - interval '1 millisecond'
    where id = 'aaaa1111-0000-4000-8000-0000000000a1';
  end loop;
  if (select login_cap_blocked_until from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a1') <> now() + interval '8 days' then
    raise exception 'FAIL cap: writing back the end it read moved a running cool-off';
  end if;
  begin
    update public.bank_logins set login_cap_blocked_until = date_trunc('milliseconds', now() + interval '8 days') - interval '2 milliseconds'
    where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: a cool-off was shortened by more than the 1 ms slack';
  exception when sqlstate 'BR001' then null;
  end;
  update public.bank_logins set login_mode = 'auto' where id = 'aaaa1111-0000-4000-8000-0000000000a1';
  if (select login_mode_cap from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a1') <> 'user_types' then
    raise exception 'FAIL cap: changing login_mode changed the cap';
  end if;
  raise notice 'PASS cap: inside the cool-off, lifting, raising and shortening are refused (BR001); lengthening and login_mode edits are not';

  -- A lowered cap gets at least 7 days on the database clock, whatever the client sent.
  update public.bank_logins set login_mode_cap = 'autofill', login_cap_blocked_until = now() - interval '1 day'
  where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  if (select login_cap_blocked_until from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a2')
     <> date_trunc('milliseconds', now()) + interval '7 days' then
    raise exception 'FAIL cap: a lowered cap kept a cool-off that had already ended';
  end if;
  -- A client reads the stored end in milliseconds and writes it back with a newer prompt time: not a shortening.
  update public.bank_logins
  set login_cap_blocked_until = date_trunc('milliseconds', login_cap_blocked_until), login_cap_reason = 'security_prompt',
      login_cap_set_at = now()
  where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  insert into public.bank_logins (id, bank, holder_name, username_ct, username_iv, password_ct, password_iv, login_mode_cap)
  values ('aaaa1111-0000-4000-8000-0000000000a3', 'PNB', 'Synthetic A',
          decode(repeat('41', 17), 'hex'), decode(repeat('42', 12), 'hex'), decode(repeat('43', 17), 'hex'), decode(repeat('44', 12), 'hex'), 'user_types');
  if (select login_cap_blocked_until from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a3')
     <> date_trunc('milliseconds', now()) + interval '7 days' then
    raise exception 'FAIL cap: a login inserted with a cap got no cool-off';
  end if;
  raise notice 'PASS cap: a lowered or inserted cap gets a cool-off of at least 7 days on the database clock, and writing it back in milliseconds is accepted';
  -- A cap with an autofill limit can still be lowered inside its cool-off.
  update public.bank_logins set login_mode_cap = 'user_types' where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  if (select login_mode_cap from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a2') <> 'user_types' then
    raise exception 'FAIL cap: a lower cap inside the cool-off did not apply';
  end if;
  raise notice 'PASS cap: a cap can be lowered further inside its cool-off';
end
$$;
reset role;

-- Ended cool-offs are set up by the table owner with the cap trigger off
-- (session_replication_role), as a clock that moved on would leave them.
do $$
begin
  set local session_replication_role = replica;
  update public.bank_logins set login_cap_blocked_until = now() - interval '1 minute' where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  set local session_replication_role = origin;
end
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  update public.bank_logins set login_mode_cap = null, login_cap_blocked_until = null where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  if (select login_mode_cap from public.bank_logins where id = 'aaaa1111-0000-4000-8000-0000000000a2') is not null then
    raise exception 'FAIL cap: a raise after the cool-off did not apply';
  end if;
  begin
    update public.bank_logins set login_cap_reason = 'because', login_cap_set_at = now() where id = 'aaaa1111-0000-4000-8000-0000000000a2';
    raise exception 'FAIL cap: free text was accepted as a cap reason';
  exception when check_violation then null;
  end;
  begin
    update public.bank_logins set login_cap_reason = 'security_prompt', login_cap_set_at = null where id = 'aaaa1111-0000-4000-8000-0000000000a2';
    raise exception 'FAIL cap: a reason without a time was accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS cap: a raise after the cool-off applies; reasons are a closed list with a time';
end
$$;
reset role;

-- The rule binds the table owner and service_role too, not only the app.
do $$
begin
  begin
    update public.bank_logins set login_mode_cap = null, login_cap_blocked_until = null where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: the table owner lifted a cap inside its cool-off';
  exception when sqlstate 'BR001' then null;
  end;
end
$$;
set local role service_role;
do $$
begin
  begin
    update public.bank_logins set login_mode_cap = null, login_cap_blocked_until = null where id = 'aaaa1111-0000-4000-8000-0000000000a1';
    raise exception 'FAIL cap: service_role lifted a cap inside its cool-off';
  exception when sqlstate 'BR001' then null;
  end;
  raise notice 'PASS cap: the table owner and service_role cannot lift a cap inside its cool-off either';
end
$$;
reset role;

-- 5i. RLS on the new columns, as user B.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_n integer;
begin
  if exists (select 1 from public.bank_logins where user_id <> 'bbbbbbbb-0000-4000-8000-000000000002') then
    raise exception 'FAIL rls: B can read A''s login caps';
  end if;
  update public.bank_logins set login_mode_cap = 'user_types', login_cap_blocked_until = now() + interval '7 days'
  where id = 'aaaa1111-0000-4000-8000-0000000000a2';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL rls: B capped A''s login'; end if;
  update public.bank_logins set login_mode_cap = 'user_types' where id = 'bbbb1111-0000-4000-8000-0000000000b1';
  get diagnostics v_n = row_count;
  if v_n <> 1 or (select login_cap_blocked_until from public.bank_logins where id = 'bbbb1111-0000-4000-8000-0000000000b1') is null then
    raise exception 'FAIL rls: B could not cap B''s own login';
  end if;
  begin
    update public.bank_logins set login_mode_cap = null, login_cap_blocked_until = null where id = 'bbbb1111-0000-4000-8000-0000000000b1';
    raise exception 'FAIL cap: B lifted B''s own cap inside its cool-off';
  exception when sqlstate 'BR001' then null;
  end;
  if exists (select 1 from public.refresh_steps where user_id <> 'bbbbbbbb-0000-4000-8000-000000000002')
     or exists (select 1 from public.accounts where user_id <> 'bbbbbbbb-0000-4000-8000-000000000002') then
    raise exception 'FAIL rls: B can read A''s steps or accounts';
  end if;
  begin
    insert into public.refresh_runs (id, record_date, mode, parent_run_id, device)
    values ('bbbb3333-0000-4000-8000-0000000000b2', '2026-12-04', 'retry_failed', 'bbbb3333-0000-4000-8000-0000000000b1', 'verify');
    insert into public.refresh_steps (run_id, bank_login_id, kind, step_order, retry_of)
    values ('bbbb3333-0000-4000-8000-0000000000b2', 'bbbb1111-0000-4000-8000-0000000000b1', 'login', 0, 'aaaa4444-0000-4000-8000-000000000003');
    raise exception 'FAIL rls: B pointed a retry step at A''s step';
  exception when foreign_key_violation then
    raise notice 'PASS rls: B cannot read or cap A''s logins, read A''s rows, or point a retry at A''s step';
  end;
end
$$;
reset role;

-- 5j. Deleting a parent step clears the retry link and keeps the retry step.
do $$
begin
  delete from public.refresh_steps where id = 'aaaa4444-0000-4000-8000-000000000003';
  if (select retry_of from public.refresh_steps where id = 'aaaa4444-0000-4000-8000-000000000006') is not null then
    raise exception 'FAIL retry: deleting the retried step did not clear retry_of';
  end if;
  raise notice 'PASS retry: deleting the retried step keeps the retry step and clears its link';
end
$$;

-- 5k. The run store's listRuns query (src/lib/db listRefreshRuns) and a step
-- inserted already skipped. The query has no owner filter of its own: RLS
-- scopes it. Runs seeded in one transaction share started_at, so the id breaks the tie.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  v_ids uuid[];
begin
  select array_agg(id) into v_ids from (
    select id from public.refresh_runs where record_date = '2026-12-04'
    order by started_at desc, id desc limit 20) q;
  if v_ids is distinct from array['aaaa3333-0000-4000-8000-0000000000a2', 'aaaa3333-0000-4000-8000-0000000000a1']::uuid[] then
    raise exception 'FAIL listRuns: A listed %', v_ids;
  end if;
  insert into public.refresh_steps (run_id, bank_login_id, kind, step_order, status, error_code, finished_at)
  values ('aaaa3333-0000-4000-8000-0000000000a2', 'aaaa1111-0000-4000-8000-0000000000a2', 'login', 9, 'skipped', 'login_blocked', now());
  if not exists (select 1 from public.refresh_steps where run_id = 'aaaa3333-0000-4000-8000-0000000000a2' and step_order = 9
                 and status = 'skipped' and error_code = 'login_blocked' and finished_at is not null) then
    raise exception 'FAIL insert: a step inserted skipped lost its error code or finish time';
  end if;
end
$$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_ids uuid[];
begin
  select array_agg(id) into v_ids from (
    select id from public.refresh_runs where record_date = '2026-12-04'
    order by started_at desc, id desc limit 20) q;
  if v_ids is distinct from array['bbbb3333-0000-4000-8000-0000000000b1']::uuid[] then
    raise exception 'FAIL listRuns rls: B listed %', v_ids;
  end if;
end
$$;
reset role;
set local role anon;
do $$
begin
  perform 1 from public.refresh_runs where record_date = '2026-12-04';
  raise exception 'FAIL listRuns rls: anon read refresh_runs';
exception when insufficient_privilege then
  raise notice 'PASS listRuns: a day''s runs newest first (id breaks ties), only the caller''s own (RLS); anon refused; a step inserted skipped keeps its error code and finish time';
end
$$;
reset role;

rollback;

\echo 'PAISE VERIFY PASSED'
