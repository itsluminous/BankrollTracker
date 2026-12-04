-- Verification for supabase/migrations/20261205000000_bank_refresh.sql.
--
-- LOCAL, DISPOSABLE DATABASE ONLY. NEVER RUN THIS AGAINST THE LIVE SUPABASE
-- PROJECT. It refuses to start if public.daily_records already exists, which
-- is true of the live database.
--
-- It needs an empty Postgres 15+ database. A plain container is simplest
-- (a `supabase start` stack would auto-apply the migration before the seed):
--
--   docker run --rm -d --name bankroll-verify -e POSTGRES_PASSWORD=verify \
--     -p 127.0.0.1:54329:5432 postgres:16
--   psql "postgresql://postgres:verify@127.0.0.1:54329/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/verify_20261205_bank_refresh.sql   # from the repo root
--   docker stop bankroll-verify
--
-- What it does:
--   1. Adds a minimal stand-in for Supabase's auth schema, roles and default
--      grants (skipped where they already exist).
--   2. Creates the ORIGINAL schema (DB_Setup.sql as of ef7cff3) and seeds two
--      synthetic users. All names and numbers are made up.
--   3. Guard: adds a child row owned by the wrong user and runs the migration.
--      The migration must abort and change nothing. psql prints the errors.
--   4. Runs the migration for real, then checks inside a transaction that is
--      rolled back at the end: rows survived, owner-tied keys reject a
--      mismatched row, RLS isolates the second user, anon cannot call the
--      function, and the function saves one account atomically.
-- Success ends with the line: VERIFY PASSED

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('public.daily_records') is not null then
    raise exception 'verify script refuses to run: public.daily_records already exists. Use an empty, disposable database.';
  end if;
end
$$;

-- 1. Stand-in for the parts of Supabase the migration relies on.
create extension if not exists "uuid-ossp";

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$$;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);

do $$
begin
  if to_regprocedure('auth.uid()') is null then
    execute $f$
      create function auth.uid() returns uuid language sql stable as $b$
        select coalesce(
          nullif(current_setting('request.jwt.claim.sub', true), ''),
          (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
        )::uuid
      $b$
    $f$;
  end if;
end
$$;

grant usage on schema public, auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
-- Supabase grants new public tables and functions to the API roles by default.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;

-- 2. Original schema, as in DB_Setup.sql at ef7cff3.
create table public.daily_records (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete cascade not null,
  record_date date not null,
  created_at timestamp with time zone default now(),
  unique (user_id, record_date)
);
alter table public.daily_records enable row level security;
create policy "Users can view their own daily records." on public.daily_records for select using (auth.uid() = user_id);
create policy "Users can insert their own daily records." on public.daily_records for insert with check (auth.uid() = user_id);
create policy "Users can update their own daily records." on public.daily_records for update using (auth.uid() = user_id);
create policy "Users can delete their own daily records." on public.daily_records for delete using (auth.uid() = user_id);

create table public.accounts (
  id uuid primary key default uuid_generate_v4(),
  daily_record_id uuid references public.daily_records(id) on delete cascade not null,
  user_id uuid references auth.users(id) on delete cascade not null,
  holder_name text not null,
  bank_name text not null,
  account_number text not null,
  balance bigint not null,
  created_at timestamp with time zone default now()
);
alter table public.accounts enable row level security;
create policy "Users can view their own accounts." on public.accounts for select using (auth.uid() = user_id);
create policy "Users can insert their own accounts." on public.accounts for insert with check (auth.uid() = user_id);
create policy "Users can update their own accounts." on public.accounts for update using (auth.uid() = user_id);
create policy "Users can delete their own accounts." on public.accounts for delete using (auth.uid() = user_id);

create table public.fixed_deposits (
  id uuid primary key default uuid_generate_v4(),
  account_id uuid references public.accounts(id) on delete cascade not null,
  user_id uuid references auth.users(id) on delete cascade not null,
  principal bigint not null,
  maturity_date date not null,
  created_at timestamp with time zone default now()
);
alter table public.fixed_deposits enable row level security;
create policy "Users can view their own fixed deposits." on public.fixed_deposits for select using (auth.uid() = user_id);
create policy "Users can insert their own fixed deposits." on public.fixed_deposits for insert with check (auth.uid() = user_id);
create policy "Users can update their own fixed deposits." on public.fixed_deposits for update using (auth.uid() = user_id);
create policy "Users can delete their own fixed deposits." on public.fixed_deposits for delete using (auth.uid() = user_id);

-- Synthetic seed. User A: two days; user B: one day with an account that has
-- the same bank and number as one of A's, to show the two never mix.
insert into auth.users (id) values
  ('aaaaaaaa-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-000000000002');

insert into public.daily_records (id, user_id, record_date) values
  ('a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-12-03'),
  ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-12-04'),
  ('b1000000-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', '2026-12-04');

insert into public.accounts (id, daily_record_id, user_id, holder_name, bank_name, account_number, balance) values
  ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'TESTBANK', '00001111', 900),
  ('a2000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'TESTBANK', '00001111', 1000),
  ('a2000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'OTHERBANK', '00002222', 2000),
  ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'Synthetic B', 'TESTBANK', '00001111', 300);

insert into public.fixed_deposits (id, account_id, user_id, principal, maturity_date) values
  ('a3000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 500, '2027-01-01'),
  ('a3000000-0000-4000-8000-000000000002', 'a2000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 600, '2027-02-01'),
  ('a3000000-0000-4000-8000-000000000003', 'a2000000-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', 800, '2027-03-01'),
  ('b3000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 100, '2027-04-01');

create temp table verify_pre as
select (select count(*) from public.daily_records) as daily_records,
       (select count(*) from public.accounts) as accounts,
       (select count(*) from public.fixed_deposits) as fixed_deposits;

-- 3. Guard. A's day gets an account row owned by B (the old schema allows
-- this). The migration must stop at its guard; its final COMMIT then rolls
-- the whole open transaction back, test row included. Expect a WARNING about
-- an open transaction, then ERROR "bank_refresh migration aborted: 1 accounts
-- rows and 0 fixed_deposits rows ...", then "current transaction is aborted"
-- errors for the remaining statements, then ROLLBACK.
\echo '== guard test: expect the errors described above'
begin;
insert into public.accounts (id, daily_record_id, user_id, holder_name, bank_name, account_number, balance) values
  ('c2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'Mismatch', 'TESTBANK', '99999999', 1);
\set ON_ERROR_STOP off
\i supabase/migrations/20261205000000_bank_refresh.sql
\set ON_ERROR_STOP on
rollback;

do $$
begin
  if to_regclass('public.backup_20261205_accounts') is not null or to_regclass('public.vault_keys') is not null then
    raise exception 'FAIL guard: the aborted migration left objects behind';
  end if;
  if exists (select 1 from public.accounts where account_number = '99999999') then
    raise exception 'FAIL guard: the test row is still present';
  end if;
  if (select count(*) from public.accounts) <> (select accounts from verify_pre) then
    raise exception 'FAIL guard: accounts count changed';
  end if;
  raise notice 'PASS guard: migration aborted and the database is unchanged';
end
$$;

-- 4. The real run.
\echo '== applying the migration'
\i supabase/migrations/20261205000000_bank_refresh.sql

begin;

-- 4a. Every row survived, unchanged and marked manual.
do $$
declare
  p record;
begin
  select * into p from verify_pre;
  if (select count(*) from public.daily_records) <> p.daily_records
     or (select count(*) from public.accounts) <> p.accounts
     or (select count(*) from public.fixed_deposits) <> p.fixed_deposits then
    raise exception 'FAIL survive: row counts changed';
  end if;
  if (select balance from public.accounts where id = 'a2000000-0000-4000-8000-000000000002') <> 1000 then
    raise exception 'FAIL survive: a balance changed';
  end if;
  if exists (select 1 from public.accounts where source <> 'manual' or bank_account_id is not null or refreshed_at is not null) then
    raise exception 'FAIL survive: existing accounts rows are not plain manual rows';
  end if;
  raise notice 'PASS survive: % daily_records, % accounts, % fixed_deposits kept', p.daily_records, p.accounts, p.fixed_deposits;
end
$$;

-- 4b. Owner-tied keys, checked as the table owner (RLS does not apply).
do $$
begin
  begin
    insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
    values ('a1000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'Mismatch', 'TESTBANK', '77777777', 1);
    raise exception 'FAIL integrity: an account row owned by another user than its day was accepted';
  exception when foreign_key_violation then
    raise notice 'PASS integrity: account row with another user''s day rejected';
  end;
  begin
    insert into public.fixed_deposits (account_id, user_id, principal, maturity_date)
    values ('a2000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 1, '2027-01-01');
    raise exception 'FAIL integrity: an FD row owned by another user than its account was accepted';
  exception when foreign_key_violation then
    raise notice 'PASS integrity: FD row with another user''s account rejected';
  end;
end
$$;

-- 4c. RLS as user B.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}', true);

do $$
begin
  if (select count(*) from public.daily_records) <> 1 or (select count(*) from public.accounts) <> 1
     or (select count(*) from public.fixed_deposits) <> 1 then
    raise exception 'FAIL rls: user B sees rows that are not B''s';
  end if;

  begin
    insert into public.bank_logins (user_id, bank, holder_name, username_ct, username_iv, password_ct, password_iv)
    values ('aaaaaaaa-0000-4000-8000-000000000001', 'PNB', 'Synthetic B',
            decode(repeat('01', 17), 'hex'), decode(repeat('02', 12), 'hex'),
            decode(repeat('03', 17), 'hex'), decode(repeat('04', 12), 'hex'));
    raise exception 'FAIL rls: B inserted a bank login for A';
  exception when insufficient_privilege then
    raise notice 'PASS rls: B cannot write a row for A';
  end;

  -- B's own rows: user_id comes from the default.
  insert into public.bank_logins (id, bank, holder_name, username_ct, username_iv, password_ct, password_iv)
  values ('bbbb1111-0000-4000-8000-000000000001', 'PNB', 'Synthetic B',
          decode(repeat('01', 17), 'hex'), decode(repeat('02', 12), 'hex'),
          decode(repeat('03', 17), 'hex'), decode(repeat('04', 12), 'hex'));
  insert into public.bank_accounts (id, bank_login_id, kind, account_last4)
  values ('bbbb2222-0000-4000-8000-000000000001', 'bbbb1111-0000-4000-8000-000000000001', 'savings', '1111');
  if (select user_id from public.bank_logins where id = 'bbbb1111-0000-4000-8000-000000000001')
     <> 'bbbbbbbb-0000-4000-8000-000000000002' then
    raise exception 'FAIL rls: default user_id is not the caller';
  end if;

  begin
    perform 1 from public.backup_20261205_accounts limit 1;
    raise exception 'FAIL rls: the API role can read a backup table';
  exception when insufficient_privilege then
    raise notice 'PASS rls: backup tables are not readable by authenticated';
  end;

  -- B refreshes B's account that shares A's bank and number.
  perform public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic B","bank_name":"TESTBANK","account_number":"00001111","balance":5}]'::jsonb);
  if (select balance from public.accounts where id = 'b2000000-0000-4000-8000-000000000001') <> 5 then
    raise exception 'FAIL rpc: B''s own account was not updated';
  end if;
  raise notice 'PASS rls: B''s snapshot updated B''s row';
end
$$;

reset role;

do $$
begin
  if (select balance from public.accounts where id = 'a2000000-0000-4000-8000-000000000002') <> 1000 then
    raise exception 'FAIL rls: B''s snapshot changed A''s account';
  end if;
  raise notice 'PASS rls: A''s matching account untouched by B''s snapshot';
end
$$;

-- 4d. anon cannot call the function.
set local role anon;
do $$
begin
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"x","bank_name":"TESTBANK","account_number":"00001111","balance":1}]'::jsonb);
    raise exception 'FAIL grants: anon called upsert_daily_snapshot';
  exception when insufficient_privilege then
    raise notice 'PASS grants: anon cannot call upsert_daily_snapshot';
  end;
end
$$;
reset role;

-- 4e. The function as user A.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  v_result jsonb;
begin
  -- One account: the manual row is matched and updated in place, its FDs replaced.
  v_result := public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"TESTBANK","account_number":"00001111","balance":1500,
       "fds":[{"principal":700,"maturity_date":"2027-06-01"}]}]'::jsonb);
  if (v_result -> 'accounts' -> 0 ->> 'account_id') <> 'a2000000-0000-4000-8000-000000000002' then
    raise exception 'FAIL rpc: the manual row was not matched';
  end if;
  if (select count(*) from public.accounts where daily_record_id = 'a1000000-0000-4000-8000-000000000002') <> 2 then
    raise exception 'FAIL rpc: a duplicate account row was created';
  end if;
  if not exists (select 1 from public.accounts where id = 'a2000000-0000-4000-8000-000000000002'
                 and balance = 1500 and source = 'refresh' and refreshed_at is not null) then
    raise exception 'FAIL rpc: the refreshed account was not saved';
  end if;
  if (select count(*) from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000002') <> 1
     or (select principal from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000002') <> 700 then
    raise exception 'FAIL rpc: FDs were not replaced';
  end if;
  if not exists (select 1 from public.accounts where id = 'a2000000-0000-4000-8000-000000000003'
                 and balance = 2000 and source = 'manual')
     or (select count(*) from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000003') <> 1 then
    raise exception 'FAIL rpc: an account not in the payload was changed';
  end if;
  raise notice 'PASS rpc: one account saved, the other untouched';

  -- Atomic: the first element is valid, the second is not. Nothing is saved.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"TESTBANK","account_number":"00001111","balance":9999,"fds":[]},
        {"holder_name":"Synthetic A","bank_name":"OTHERBANK","account_number":"00002222","balance":12.5}]'::jsonb);
    raise exception 'FAIL atomic: an invalid payload was accepted';
  exception when invalid_parameter_value then
    null;
  end;
  if (select balance from public.accounts where id = 'a2000000-0000-4000-8000-000000000002') <> 1500
     or (select count(*) from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000002') <> 1 then
    raise exception 'FAIL atomic: part of a failed call was saved';
  end if;
  raise notice 'PASS atomic: a call with one bad account saved nothing';

  -- No "fds" key keeps the account's FDs.
  perform public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"TESTBANK","account_number":"00001111","balance":1600}]'::jsonb);
  if (select count(*) from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000002') <> 1 then
    raise exception 'FAIL rpc: FDs changed although the payload had no fds key';
  end if;
  raise notice 'PASS rpc: no fds key keeps the FDs';

  -- A new day creates the day and the account.
  v_result := public.upsert_daily_snapshot('2026-12-05',
    '[{"holder_name":"Synthetic A","bank_name":"TESTBANK","account_number":"00001111","balance":1700}]'::jsonb);
  if not exists (select 1 from public.daily_records d join public.accounts a on a.daily_record_id = d.id
                 where d.record_date = '2026-12-05' and a.balance = 1700 and a.source = 'refresh') then
    raise exception 'FAIL rpc: a new day was not created';
  end if;
  raise notice 'PASS rpc: new day created';

  -- A cannot link B's bank account.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"bank_account_id":"bbbb2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
         "bank_name":"TESTBANK","account_number":"00001111","balance":1}]'::jsonb);
    raise exception 'FAIL rpc: A linked an account row to B''s bank account';
  exception when foreign_key_violation then
    raise notice 'PASS rpc: another user''s bank_account_id is rejected';
  end;

  -- Two manual rows for the same account and day: refuse rather than guess.
  insert into public.accounts (daily_record_id, holder_name, bank_name, account_number, balance, user_id)
  values ('a1000000-0000-4000-8000-000000000002', 'Synthetic A', 'OTHERBANK', '00002222', 1,
          'aaaaaaaa-0000-4000-8000-000000000001');
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"OTHERBANK","account_number":"00002222","balance":3}]'::jsonb);
    raise exception 'FAIL rpc: an ambiguous match was accepted';
  exception when cardinality_violation then
    raise notice 'PASS rpc: ambiguous manual match refused';
  end;
end
$$;

reset role;

-- 4f. No identity: refused.
do $$
begin
  perform set_config('request.jwt.claims', '', true);
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"x","bank_name":"TESTBANK","account_number":"00001111","balance":1}]'::jsonb);
    raise exception 'FAIL rpc: a call with no user was accepted';
  exception when invalid_authorization_specification then
    raise notice 'PASS rpc: a call with no user is refused';
  end;
end
$$;

rollback;

\echo 'VERIFY PASSED'
