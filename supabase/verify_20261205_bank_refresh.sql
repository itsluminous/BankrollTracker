-- Verification for supabase/migrations/20261205000000_bank_refresh.sql.
--
-- LOCAL, DISPOSABLE DATABASE ONLY. NEVER RUN THIS AGAINST ANY SUPABASE
-- PROJECT. Its setup runs in one transaction that first refuses any database
-- that has anything in schema public, an auth schema, or any of the roles
-- supabase_admin, authenticator, anon, authenticated, service_role, so on a
-- real project or a used local server that setup is rolled
-- back even in a client that ignores errors; every later section also runs in
-- a transaction that ends in ROLLBACK, apart from the migration itself, which
-- only psql's \i can load. Run it with psql only.
--
-- It needs an empty plain Postgres 15+ database of its own. It creates the
-- cluster-wide roles anon, authenticated and service_role, so use a throwaway
-- container, not a shared local server. One run per fresh container:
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

begin;

do $$
begin
  if to_regclass('public.daily_records') is not null
     or exists (select 1 from pg_namespace where nspname = 'auth')
     or exists (select 1 from pg_roles where rolname in ('supabase_admin', 'authenticator', 'anon', 'authenticated', 'service_role'))
     or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public') then
    raise exception 'verify script refuses to run: this is not an empty plain Postgres database. Use a disposable container.';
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
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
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

grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase grants new public tables and functions to the API roles by default.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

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

commit;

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

-- 4b. Owner tie, checked as the table owner (RLS does not apply).
do $$
begin
  if exists (
    select 1 from pg_constraint
    where contype = 'f' and conrelid in ('public.accounts'::regclass, 'public.fixed_deposits'::regclass)
    group by conrelid, confrelid having count(*) > 1
  ) then
    raise exception 'FAIL embed: two foreign keys between the same tables would break PostgREST embedded selects';
  end if;
  raise notice 'PASS embed: one foreign key per parent, so the app''s embedded selects stay unambiguous';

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
  begin
    update public.accounts set user_id = 'bbbbbbbb-0000-4000-8000-000000000002'
    where id = 'a2000000-0000-4000-8000-000000000002';
    raise exception 'FAIL integrity: an account row changed owner';
  exception when check_violation then
    raise notice 'PASS integrity: an account row cannot change owner';
  end;
  begin
    update public.daily_records set user_id = 'bbbbbbbb-0000-4000-8000-000000000002'
    where id = 'a1000000-0000-4000-8000-000000000002';
    raise exception 'FAIL integrity: a daily record changed owner';
  exception when check_violation then
    raise notice 'PASS integrity: a daily record cannot change owner';
  end;
  -- The app's own write shape (child user_id = signed-in user) still works.
  insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
  values ('a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Synthetic A', 'NEWBANK', '00003333', 5);
  raise notice 'PASS integrity: a correctly owned account row is accepted';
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

  -- Owner tie through the API: B cannot hang rows under A's day or A's account.
  begin
    insert into public.accounts (daily_record_id, user_id, holder_name, bank_name, account_number, balance)
    values ('a1000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'Synthetic B', 'TESTBANK', '55555555', 1);
    raise exception 'FAIL integrity: B added an account row under A''s day';
  exception when foreign_key_violation then
    raise notice 'PASS integrity: B cannot add an account row under A''s day';
  end;
  begin
    update public.fixed_deposits set account_id = 'a2000000-0000-4000-8000-000000000002'
    where id = 'b3000000-0000-4000-8000-000000000001';
    raise exception 'FAIL integrity: B moved an FD under A''s account';
  exception when foreign_key_violation then
    raise notice 'PASS integrity: B cannot move an FD under A''s account';
  end;
  begin
    truncate public.daily_records;
    raise exception 'FAIL grants: authenticated truncated daily_records';
  exception when insufficient_privilege then
    raise notice 'PASS grants: authenticated cannot truncate the original tables';
  end;
end
$$;

reset role;

-- A's rows in the new tables, written as the owner, for the isolation check.
insert into public.vault_keys (user_id, salt, wrapped_dek, wrap_iv)
values ('aaaaaaaa-0000-4000-8000-000000000001', decode(repeat('05', 16), 'hex'),
        decode(repeat('06', 49), 'hex'), decode(repeat('07', 12), 'hex'));
insert into public.bank_logins (id, user_id, bank, holder_name, username_ct, username_iv, password_ct, password_iv)
values ('aaaa1111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'HDFC', 'Synthetic A',
        decode(repeat('01', 17), 'hex'), decode(repeat('02', 12), 'hex'),
        decode(repeat('03', 17), 'hex'), decode(repeat('04', 12), 'hex'));
insert into public.bank_accounts (id, user_id, bank_login_id, kind, account_last4)
values ('aaaa2222-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001',
        'aaaa1111-0000-4000-8000-000000000001', 'savings', '1111');
insert into public.refresh_runs (id, user_id, record_date, mode, device)
values ('aaaa3333-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', '2026-12-04', 'full', 'verify');
insert into public.refresh_steps (user_id, run_id, bank_login_id, kind)
values ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaa3333-0000-4000-8000-000000000001',
        'aaaa1111-0000-4000-8000-000000000001', 'login');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_n integer;
begin
  if (select count(*) from public.vault_keys) <> 0
     or (select count(*) from public.bank_logins where user_id <> 'bbbbbbbb-0000-4000-8000-000000000002') <> 0
     or (select count(*) from public.bank_accounts where user_id <> 'bbbbbbbb-0000-4000-8000-000000000002') <> 0
     or (select count(*) from public.refresh_runs) <> 0 or (select count(*) from public.refresh_steps) <> 0 then
    raise exception 'FAIL rls: B can read A''s rows in a new table';
  end if;
  update public.bank_logins set holder_name = 'x' where id = 'aaaa1111-0000-4000-8000-000000000001';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL rls: B updated A''s bank login'; end if;
  delete from public.bank_logins where id = 'aaaa1111-0000-4000-8000-000000000001';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL rls: B deleted A''s bank login'; end if;
  begin
    insert into public.refresh_runs (record_date, mode, parent_run_id, device)
    values ('2026-12-04', 'retry_failed', 'aaaa3333-0000-4000-8000-000000000001', 'verify');
    raise exception 'FAIL rls: B created a retry of A''s run';
  exception when foreign_key_violation then
    raise notice 'PASS rls: B cannot point a run at A''s run';
  end;
  raise notice 'PASS rls: B cannot read, change or delete A''s rows in the new tables';
end
$$;
reset role;

set local role service_role;
do $$
begin
  begin
    perform 1 from public.backup_20261205_accounts limit 1;
    raise exception 'FAIL grants: service_role can read a backup table';
  exception when insufficient_privilege then
    raise notice 'PASS grants: backup tables are not readable by service_role';
  end;
end
$$;
reset role;

set local role anon;
do $$
begin
  begin
    perform 1 from public.bank_logins limit 1;
    raise exception 'FAIL grants: anon can read bank_logins';
  exception when insufficient_privilege then
    raise notice 'PASS grants: anon cannot read bank_logins';
  end;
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

  -- "fds": [] removes the account's FDs.
  perform public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"OTHERBANK","account_number":"00002222","balance":2100,"fds":[]}]'::jsonb);
  if (select count(*) from public.fixed_deposits where account_id = 'a2000000-0000-4000-8000-000000000003') <> 0 then
    raise exception 'FAIL rpc: fds [] did not clear the FDs';
  end if;
  raise notice 'PASS rpc: fds [] clears the FDs';

  -- Linking: a bank_account_id links the manual row, and later calls find it by the link
  -- even when the payload's bank name changes; the result reports the stored link.
  v_result := public.upsert_daily_snapshot('2026-12-04',
    '[{"bank_account_id":"aaaa2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
       "bank_name":" testbank ","account_number":"00001111","balance":1650}]'::jsonb);
  if (v_result -> 'accounts' -> 0 ->> 'account_id') <> 'a2000000-0000-4000-8000-000000000002'
     or (v_result -> 'accounts' -> 0 ->> 'bank_account_id') <> 'aaaa2222-0000-4000-8000-000000000001' then
    raise exception 'FAIL rpc: the manual row was not matched and linked';
  end if;
  v_result := public.upsert_daily_snapshot('2026-12-04',
    '[{"bank_account_id":"aaaa2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
       "bank_name":"TESTBANK RENAMED","account_number":"00001111","balance":1660}]'::jsonb);
  if (v_result -> 'accounts' -> 0 ->> 'account_id') <> 'a2000000-0000-4000-8000-000000000002' then
    raise exception 'FAIL rpc: the linked row was not found by its link';
  end if;
  v_result := public.upsert_daily_snapshot('2026-12-04',
    '[{"holder_name":"Synthetic A","bank_name":"TESTBANK RENAMED","account_number":"00001111","balance":1670}]'::jsonb);
  if (v_result -> 'accounts' -> 0 ->> 'bank_account_id') <> 'aaaa2222-0000-4000-8000-000000000001' then
    raise exception 'FAIL rpc: the result did not report the stored link';
  end if;
  raise notice 'PASS rpc: link, find by link, and report the stored link';

  -- Found by its link, the row may not be renamed into another row of the day.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"bank_account_id":"aaaa2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
         "bank_name":"OTHERBANK","account_number":"00002222","balance":8}]'::jsonb);
    raise exception 'FAIL rpc: a linked row was renamed into another row';
  exception when cardinality_violation then
    raise notice 'PASS rpc: a linked row cannot take another row''s name and number';
  end;

  -- One row reached twice in one call, once by name and once by its link: refused.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"TESTBANK RENAMED","account_number":"00001111","balance":5},
        {"bank_account_id":"aaaa2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
         "bank_name":"ANOTHER NAME","account_number":"99990000","balance":9}]'::jsonb);
    raise exception 'FAIL rpc: one row was written twice in one call';
  exception when invalid_parameter_value then
    raise notice 'PASS rpc: one row reached twice in one call is refused';
  end;

  -- A name match that is linked to a different bank account: refused, not duplicated.
  insert into public.bank_accounts (id, bank_login_id, kind, account_last4)
  values ('aaaa2222-0000-4000-8000-000000000002', 'aaaa1111-0000-4000-8000-000000000001', 'current', '1111');
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"bank_account_id":"aaaa2222-0000-4000-8000-000000000002","holder_name":"Synthetic A",
         "bank_name":"TESTBANK RENAMED","account_number":"00001111","balance":7}]'::jsonb);
    raise exception 'FAIL rpc: a second link created or overwrote a row';
  exception when cardinality_violation then
    raise notice 'PASS rpc: a name match linked to another bank account is refused';
  end;
  if (select count(*) from public.accounts where daily_record_id = 'a1000000-0000-4000-8000-000000000002') <> 2 then
    raise exception 'FAIL rpc: a duplicate row was created for a linked account';
  end if;

  -- Deleting the bank login unlinks the day's row and keeps it.
  delete from public.bank_logins where id = 'aaaa1111-0000-4000-8000-000000000001';
  if not exists (select 1 from public.accounts where id = 'a2000000-0000-4000-8000-000000000002'
                 and bank_account_id is null and balance = 1670) then
    raise exception 'FAIL unlink: deleting a bank login did not keep and unlink the account row';
  end if;
  raise notice 'PASS unlink: deleting a bank login keeps the day''s row, unlinked';

  -- A real-looking but impossible FD date is refused with the function's own error.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"OTHERBANK","account_number":"00002222","balance":1,
         "fds":[{"principal":1,"maturity_date":"2027-13-01"}]}]'::jsonb);
    raise exception 'FAIL rpc: an impossible FD date was accepted';
  exception when invalid_parameter_value then
    raise notice 'PASS rpc: an impossible FD date is refused as invalid input';
  end;

  -- A new day creates the day and the account.
  v_result := public.upsert_daily_snapshot('2026-12-05',
    '[{"holder_name":"Synthetic A","bank_name":"TESTBANK","account_number":"00001111","balance":1700}]'::jsonb);
  if not exists (select 1 from public.daily_records d join public.accounts a on a.daily_record_id = d.id
                 where d.record_date = '2026-12-05' and a.balance = 1700 and a.source = 'refresh') then
    raise exception 'FAIL rpc: a new day was not created';
  end if;
  raise notice 'PASS rpc: new day created';

  -- A cannot link B's bank account (the update path: the row is A's unlinked
  -- manual row for this account).
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"bank_account_id":"bbbb2222-0000-4000-8000-000000000001","holder_name":"Synthetic A",
         "bank_name":"TESTBANK RENAMED","account_number":"00001111","balance":1}]'::jsonb);
    raise exception 'FAIL rpc: A linked an account row to B''s bank account';
  exception when foreign_key_violation then
    raise notice 'PASS rpc: another user''s bank_account_id is rejected';
  end;

  -- The same account twice in one call: refused.
  begin
    perform public.upsert_daily_snapshot('2026-12-04',
      '[{"holder_name":"Synthetic A","bank_name":"OTHERBANK","account_number":"00002222","balance":1},
        {"holder_name":"Synthetic A","bank_name":"otherbank","account_number":"00002222","balance":2}]'::jsonb);
    raise exception 'FAIL rpc: a duplicated account in one call was accepted';
  exception when invalid_parameter_value then
    raise notice 'PASS rpc: a duplicated account in one call is refused';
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

-- 4f. Deleting a user removes all of their rows along every cascade path, and
-- only theirs.
do $$
begin
  delete from auth.users where id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if exists (select 1 from public.daily_records where user_id = 'bbbbbbbb-0000-4000-8000-000000000002')
     or exists (select 1 from public.accounts where user_id = 'bbbbbbbb-0000-4000-8000-000000000002')
     or exists (select 1 from public.bank_logins where user_id = 'bbbbbbbb-0000-4000-8000-000000000002')
     or exists (select 1 from public.bank_accounts where user_id = 'bbbbbbbb-0000-4000-8000-000000000002') then
    raise exception 'FAIL cascade: a deleted user''s rows remain';
  end if;
  if not exists (select 1 from public.accounts where user_id = 'aaaaaaaa-0000-4000-8000-000000000001') then
    raise exception 'FAIL cascade: deleting B removed A''s rows';
  end if;
  raise notice 'PASS cascade: deleting a user removes exactly their rows';
end
$$;

-- 4g. No identity: refused.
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
