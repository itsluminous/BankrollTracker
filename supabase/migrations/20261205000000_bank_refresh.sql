-- Bank refresh schema (additive). Design: the in-app refresh design's
-- ARCHITECTURE.md, sections 4-6 (security model, schema, resume and retry).
--
-- What this does, in one transaction. It first stops unless the server is
-- Postgres 15 or later and locks daily_records, accounts and fixed_deposits
-- against all access, then runs the numbered sections below:
--   0. Aborts with counts if any child row's user_id differs from its parent's.
--   1. Backs up the three tables (backup_20261205_*), locked down from the API.
--   2. Creates vault_keys, bank_logins, bank_accounts, refresh_runs and
--      refresh_steps.
--   3. Turns on RLS for them, limited to auth.uid(), and tightens grants.
--   4. Adds accounts.bank_account_id, accounts.source ('manual' for every
--      existing row) and accounts.refreshed_at.
--   5. Ties child rows to their parent's owner with triggers (not composite
--      foreign keys: a second foreign key between daily_records and accounts,
--      or accounts and fixed_deposits, makes the app's PostgREST embedded
--      selects ambiguous, PGRST201).
--   6. Defines upsert_daily_snapshot, which saves the accounts it is given
--      (usually one) for a day atomically and leaves other accounts' rows alone.
--   7. Checks that every pre-existing row is still present and unchanged.
--
-- Nothing here drops, truncates or deletes existing data. The only DELETE is in
-- upsert_daily_snapshot and removes only the FD rows of the one account being
-- saved, for the calling user, inside the same transaction as their replacement.
--
-- Apply with the Supabase SQL editor or `psql -v ON_ERROR_STOP=1 -f <this file>`,
-- at a quiet time: the locks below hold the three tables, and the new foreign
-- keys to auth.users briefly block sign-ins, until the commit (seconds). If the
-- tables are busy for 10 seconds the lock times out and nothing changes.
-- The file carries its own BEGIN/COMMIT; do not wrap it in another transaction.
-- This repo is not a Supabase CLI project (no config.toml, and the base tables
-- live in DB_Setup.sql, not in a migration), so `supabase db push` and
-- `supabase start` must not be pointed at this file as it stands.
-- Undo and restore: supabase/ROLLBACK_20261205_bank_refresh.md.

begin;

do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'bank_refresh migration needs Postgres 15 or later (ON DELETE SET NULL with a column list). Nothing was changed.';
  end if;
end
$$;

-- Give up rather than queue the app behind a long wait for the lock.
set local lock_timeout = '10s';
lock table public.daily_records, public.accounts, public.fixed_deposits in access exclusive mode;

-- 0. Pre-flight guard: the owner triggers below assume every child row already
-- belongs to the same user as its parent. Stop before changing anything if not.
do $$
declare
  v_bad_accounts bigint;
  v_bad_fds bigint;
begin
  select count(*) into v_bad_accounts
  from public.accounts a
  join public.daily_records d on d.id = a.daily_record_id
  where a.user_id is distinct from d.user_id;

  select count(*) into v_bad_fds
  from public.fixed_deposits f
  join public.accounts a on a.id = f.account_id
  where f.user_id is distinct from a.user_id;

  if v_bad_accounts > 0 or v_bad_fds > 0 then
    raise exception 'bank_refresh migration aborted: % accounts rows and % fixed_deposits rows have a user_id that differs from their parent row. Nothing was changed.',
      v_bad_accounts, v_bad_fds;
  end if;
end
$$;

-- 1. Backups. Same columns and rows as the originals at this moment. RLS on with
-- no policy and all API grants revoked (service_role included), so only the
-- database owner can read them.
create table public.backup_20261205_daily_records as table public.daily_records;
create table public.backup_20261205_accounts as table public.accounts;
create table public.backup_20261205_fixed_deposits as table public.fixed_deposits;

alter table public.backup_20261205_daily_records enable row level security;
alter table public.backup_20261205_accounts enable row level security;
alter table public.backup_20261205_fixed_deposits enable row level security;

revoke all on table public.backup_20261205_daily_records from public, anon, authenticated, service_role;
revoke all on table public.backup_20261205_accounts from public, anon, authenticated, service_role;
revoke all on table public.backup_20261205_fixed_deposits from public, anon, authenticated, service_role;

comment on table public.backup_20261205_daily_records is 'Backup taken by migration 20261205000000_bank_refresh. Remove it once it is no longer needed.';
comment on table public.backup_20261205_accounts is 'Backup taken by migration 20261205000000_bank_refresh. Remove it once it is no longer needed.';
comment on table public.backup_20261205_fixed_deposits is 'Backup taken by migration 20261205000000_bank_refresh. Remove it once it is no longer needed.';

-- 2. New tables. Credentials are stored only as AES-GCM ciphertext and IV
-- (bytea); the key version is a header byte inside each ciphertext value.
create table public.vault_keys (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  kdf text not null default 'pbkdf2-sha256' check (kdf in ('pbkdf2-sha256')),
  iterations integer not null default 600000 check (iterations >= 600000),
  salt bytea not null check (octet_length(salt) between 16 and 64),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) between 17 and 256),
  wrap_iv bytea not null check (octet_length(wrap_iv) = 12),
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

create table public.bank_logins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  bank text not null check (bank in ('HDFC', 'PNB')),
  holder_name text not null check (char_length(holder_name) between 1 and 200),
  username_ct bytea not null check (octet_length(username_ct) between 17 and 1024),
  username_iv bytea not null check (octet_length(username_iv) = 12),
  password_ct bytea not null check (octet_length(password_ct) between 17 and 1024),
  password_iv bytea not null check (octet_length(password_iv) = 12),
  login_mode text not null default 'user_types' check (login_mode in ('user_types', 'autofill', 'auto')),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint bank_logins_distinct_ivs check (username_iv <> password_iv),
  constraint bank_logins_id_user_id_key unique (id, user_id)
);

create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  bank_login_id uuid not null,
  kind text not null check (kind in ('savings', 'current')),
  account_last4 text not null check (account_last4 ~ '^[0-9]{4}$'),
  has_fds boolean not null default false,
  created_at timestamptz not null default now(),
  constraint bank_accounts_id_user_id_key unique (id, user_id),
  constraint bank_accounts_id_login_user_key unique (id, bank_login_id, user_id),
  constraint bank_accounts_login_owner_fkey foreign key (bank_login_id, user_id)
    references public.bank_logins(id, user_id) on delete cascade
);

create table public.refresh_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  record_date date not null,
  mode text not null check (mode in ('full', 'retry_failed')),
  parent_run_id uuid,
  device text not null check (char_length(device) between 1 and 100),
  status text not null default 'running' check (status in ('running', 'done', 'partial', 'cancelled')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint refresh_runs_parent_matches_mode check (
    (mode = 'full' and parent_run_id is null) or (mode = 'retry_failed' and parent_run_id is not null)
  ),
  constraint refresh_runs_id_user_id_key unique (id, user_id),
  constraint refresh_runs_parent_owner_fkey foreign key (parent_run_id, user_id)
    references public.refresh_runs(id, user_id) on delete cascade
);

create table public.refresh_steps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  run_id uuid not null,
  bank_login_id uuid not null,
  bank_account_id uuid,
  kind text not null check (kind in ('login', 'balance', 'fds')),
  status text not null default 'pending' check (status in ('pending', 'running', 'needs_user', 'done', 'failed', 'skipped')),
  error_code text check (error_code is null or error_code ~ '^[a-z_]{1,40}$'),
  started_at timestamptz,
  finished_at timestamptz,
  constraint refresh_steps_account_matches_kind check ((kind = 'login') = (bank_account_id is null)),
  constraint refresh_steps_run_owner_fkey foreign key (run_id, user_id)
    references public.refresh_runs(id, user_id) on delete cascade,
  constraint refresh_steps_login_owner_fkey foreign key (bank_login_id, user_id)
    references public.bank_logins(id, user_id) on delete cascade,
  constraint refresh_steps_account_owner_fkey foreign key (bank_account_id, bank_login_id, user_id)
    references public.bank_accounts(id, bank_login_id, user_id) on delete cascade
);

create index bank_logins_user_id_idx on public.bank_logins(user_id);
create index bank_accounts_user_id_idx on public.bank_accounts(user_id);
create index bank_accounts_login_idx on public.bank_accounts(bank_login_id, user_id);
create index refresh_runs_user_date_idx on public.refresh_runs(user_id, record_date);
create index refresh_runs_parent_idx on public.refresh_runs(parent_run_id, user_id);
create index refresh_steps_user_id_idx on public.refresh_steps(user_id);
create index refresh_steps_run_idx on public.refresh_steps(run_id, user_id);
create index refresh_steps_login_idx on public.refresh_steps(bank_login_id, user_id);
create index refresh_steps_account_idx on public.refresh_steps(bank_account_id, bank_login_id, user_id);

-- 3. Row Level Security: each user sees and writes only their own rows.
alter table public.vault_keys enable row level security;
alter table public.bank_logins enable row level security;
alter table public.bank_accounts enable row level security;
alter table public.refresh_runs enable row level security;
alter table public.refresh_steps enable row level security;

create policy "Users manage their own vault key." on public.vault_keys
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own bank logins." on public.bank_logins
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own bank accounts." on public.bank_accounts
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own refresh runs." on public.refresh_runs
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users manage their own refresh steps." on public.refresh_steps
  for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on table public.vault_keys from anon;
revoke truncate, references, trigger on table public.vault_keys from authenticated;
revoke all on table public.bank_logins from anon;
revoke truncate, references, trigger on table public.bank_logins from authenticated;
revoke all on table public.bank_accounts from anon;
revoke truncate, references, trigger on table public.bank_accounts from authenticated;
revoke all on table public.refresh_runs from anon;
revoke truncate, references, trigger on table public.refresh_runs from authenticated;
revoke all on table public.refresh_steps from anon;
revoke truncate, references, trigger on table public.refresh_steps from authenticated;

-- TRUNCATE skips RLS and row triggers; the API never needs it, nor REFERENCES
-- or TRIGGER, on the original tables either.
revoke truncate, references, trigger on table public.daily_records, public.accounts, public.fixed_deposits
  from anon, authenticated;

-- 4. New columns on accounts. The default fills 'manual' for every existing row.
alter table public.accounts add column if not exists bank_account_id uuid;
alter table public.accounts add column if not exists source text not null default 'manual';
alter table public.accounts add column if not exists refreshed_at timestamptz;
alter table public.accounts add constraint accounts_source_check check (source in ('manual', 'refresh', 'carried'));

-- 5. Owner tie for the existing child tables, enforced by triggers: an accounts
-- row must have its daily record's user_id, a fixed_deposits row its account's,
-- and a parent's user_id cannot change. The guard above proved existing rows
-- already satisfy this. Triggers rather than composite foreign keys, because a
-- second foreign key between the same two tables makes PostgREST's embedded
-- selects (daily_records -> accounts -> fixed_deposits, used by the app) fail
-- with PGRST201. Trigger functions run as the caller, so RLS still applies.
create or replace function public.enforce_daily_records_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'daily_records.user_id cannot change' using errcode = '23514';
  end if;
  return new;
end
$$;

create or replace function public.enforce_accounts_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'accounts.user_id cannot change' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.daily_records d
    where d.id = new.daily_record_id and d.user_id = new.user_id
  ) then
    raise exception 'an accounts row must belong to the same user as its daily record' using errcode = '23503';
  end if;
  return new;
end
$$;

create or replace function public.enforce_fixed_deposits_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.accounts a
    where a.id = new.account_id and a.user_id = new.user_id
  ) then
    raise exception 'a fixed_deposits row must belong to the same user as its account' using errcode = '23503';
  end if;
  return new;
end
$$;

create trigger daily_records_owner_immutable
  before update of user_id on public.daily_records
  for each row execute function public.enforce_daily_records_owner();
create trigger accounts_owner_matches_day
  before insert or update of daily_record_id, user_id on public.accounts
  for each row execute function public.enforce_accounts_owner();
create trigger fixed_deposits_owner_matches_account
  before insert or update of account_id, user_id on public.fixed_deposits
  for each row execute function public.enforce_fixed_deposits_owner();

-- Link to the bank account a refresh read. Deleting a bank login or bank
-- account unlinks the day's rows (bank_account_id set null) and keeps them.
alter table public.accounts add constraint accounts_bank_account_owner_fkey
  foreign key (bank_account_id, user_id) references public.bank_accounts(id, user_id)
  on delete set null (bank_account_id);

create unique index accounts_daily_record_bank_account_key
  on public.accounts(daily_record_id, bank_account_id) where bank_account_id is not null;
create index accounts_daily_record_idx on public.accounts(daily_record_id);
create index accounts_bank_account_idx on public.accounts(bank_account_id, user_id);

-- 6. upsert_daily_snapshot(p_date, p_accounts): save the given accounts for one
-- day in one transaction. Runs as the caller (RLS applies). Each element:
--   {"bank_account_id": uuid|null, "holder_name", "bank_name", "account_number",
--    "balance": integer, "fds": [{"principal": integer, "maturity_date": "yyyy-mm-dd"}]}
-- An element with no "fds" key keeps that account's FDs; an "fds" array (even
-- empty) replaces them. Accounts not in the payload are not touched. Any invalid
-- element raises and nothing from the call is saved. The function's own error
-- messages never include submitted values; an error raised by a constraint
-- (for example the bank_account_id foreign key) can name the key in its DETAIL.
create or replace function public.upsert_daily_snapshot(p_date date, p_accounts jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_record_id uuid;
  v_item jsonb;
  v_fd jsonb;
  v_bank_account_id uuid;
  v_holder_name text;
  v_bank_name text;
  v_account_number text;
  v_balance bigint;
  v_account_id uuid;
  v_linked uuid;
  v_maturity date;
  v_seen uuid[] := '{}';
  v_results jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'upsert_daily_snapshot: not authenticated' using errcode = '28000';
  end if;
  if p_date is null then
    raise exception 'upsert_daily_snapshot: p_date is required' using errcode = '22023';
  end if;
  if p_accounts is null or jsonb_typeof(p_accounts) <> 'array'
     or jsonb_array_length(p_accounts) < 1 or jsonb_array_length(p_accounts) > 50 then
    raise exception 'upsert_daily_snapshot: p_accounts must be an array of 1 to 50 accounts' using errcode = '22023';
  end if;
  if octet_length(p_accounts::text) > 262144 then
    raise exception 'upsert_daily_snapshot: p_accounts is larger than 256 KiB' using errcode = '22023';
  end if;

  insert into public.daily_records (user_id, record_date)
  values (v_uid, p_date)
  on conflict (user_id, record_date) do nothing;

  -- Lock the day so two snapshots for the same day are applied one after the other.
  select d.id into v_record_id
  from public.daily_records d
  where d.user_id = v_uid and d.record_date = p_date
  for no key update;
  if v_record_id is null then
    -- The day was deleted by another request between the insert and the lock.
    raise exception 'upsert_daily_snapshot: the day changed during the save; retry' using errcode = '40001';
  end if;

  for v_item in select e.value from jsonb_array_elements(p_accounts) as e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'upsert_daily_snapshot: each account must be an object' using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'holder_name') is distinct from 'string'
       or jsonb_typeof(v_item -> 'bank_name') is distinct from 'string'
       or jsonb_typeof(v_item -> 'account_number') is distinct from 'string' then
      raise exception 'upsert_daily_snapshot: holder_name, bank_name and account_number must be strings' using errcode = '22023';
    end if;
    v_holder_name := nullif(btrim(v_item ->> 'holder_name'), '');
    v_bank_name := nullif(btrim(v_item ->> 'bank_name'), '');
    v_account_number := nullif(btrim(v_item ->> 'account_number'), '');
    if v_holder_name is null or v_bank_name is null or v_account_number is null
       or char_length(v_holder_name) > 200 or char_length(v_bank_name) > 200
       or char_length(v_account_number) > 200 then
      raise exception 'upsert_daily_snapshot: holder_name, bank_name and account_number need 1 to 200 characters' using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'balance') is distinct from 'number'
       or (v_item ->> 'balance') !~ '^-?[0-9]{1,18}$' then
      raise exception 'upsert_daily_snapshot: balance must be an integer' using errcode = '22023';
    end if;
    v_balance := (v_item ->> 'balance')::bigint;

    v_bank_account_id := null;
    if jsonb_typeof(v_item -> 'bank_account_id') = 'string' then
      if (v_item ->> 'bank_account_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
        raise exception 'upsert_daily_snapshot: bank_account_id must be a uuid' using errcode = '22023';
      end if;
      v_bank_account_id := (v_item ->> 'bank_account_id')::uuid;
    elsif jsonb_typeof(v_item -> 'bank_account_id') is distinct from 'null'
          and v_item ? 'bank_account_id' then
      raise exception 'upsert_daily_snapshot: bank_account_id must be a uuid or null' using errcode = '22023';
    end if;

    -- Find today's row for this account: first by its linked bank account, then
    -- by bank name and account number, ignoring surrounding spaces and the bank
    -- name's case. A row found by name that is linked to a different bank
    -- account is refused rather than duplicated.
    v_account_id := null;
    v_linked := null;
    if v_bank_account_id is not null then
      select a.id into v_account_id
      from public.accounts a
      where a.daily_record_id = v_record_id and a.user_id = v_uid
        and a.bank_account_id = v_bank_account_id
      for update;
      -- Found by its link: refuse to rename it into another row of the day.
      if v_account_id is not null and exists (
        select 1 from public.accounts a
        where a.daily_record_id = v_record_id and a.user_id = v_uid and a.id <> v_account_id
          and lower(btrim(a.bank_name)) = lower(v_bank_name)
          and btrim(a.account_number) = v_account_number
      ) then
        raise exception 'upsert_daily_snapshot: another row for this day already has this bank name and number' using errcode = '21000';
      end if;
    end if;

    if v_account_id is null then
      begin
        select a.id, a.bank_account_id into strict v_account_id, v_linked
        from public.accounts a
        where a.daily_record_id = v_record_id and a.user_id = v_uid
          and lower(btrim(a.bank_name)) = lower(v_bank_name)
          and btrim(a.account_number) = v_account_number
        for update;
      exception
        when no_data_found then
          v_account_id := null;
        when too_many_rows then
          raise exception 'upsert_daily_snapshot: more than one row matches an account for this day; fix them by hand first' using errcode = '21000';
      end;
      if v_bank_account_id is not null and v_linked is not null and v_linked <> v_bank_account_id then
        raise exception 'upsert_daily_snapshot: the matching row for this day is linked to a different bank account' using errcode = '21000';
      end if;
    end if;

    -- The same account twice in one call is a caller bug; refuse it.
    if v_account_id is not null then
      if v_account_id = any(v_seen) then
        raise exception 'upsert_daily_snapshot: an account appears more than once in p_accounts' using errcode = '22023';
      end if;
    end if;

    if v_account_id is null then
      insert into public.accounts (
        daily_record_id, user_id, holder_name, bank_name, account_number, balance,
        bank_account_id, source, refreshed_at
      )
      values (
        v_record_id, v_uid, v_holder_name, v_bank_name, v_account_number, v_balance,
        v_bank_account_id, 'refresh', now()
      )
      returning id into v_account_id;
      v_linked := v_bank_account_id;
    else
      update public.accounts a
      set holder_name = v_holder_name,
          bank_name = v_bank_name,
          account_number = v_account_number,
          balance = v_balance,
          bank_account_id = coalesce(v_bank_account_id, a.bank_account_id),
          source = 'refresh',
          refreshed_at = now()
      where a.id = v_account_id and a.user_id = v_uid
      returning a.bank_account_id into v_linked;
    end if;

    if v_item ? 'fds' then
      if jsonb_typeof(v_item -> 'fds') <> 'array' or jsonb_array_length(v_item -> 'fds') > 100 then
        raise exception 'upsert_daily_snapshot: fds must be an array of at most 100 deposits' using errcode = '22023';
      end if;

      delete from public.fixed_deposits where account_id = v_account_id and user_id = v_uid;

      for v_fd in select e.value from jsonb_array_elements(v_item -> 'fds') as e loop
        if jsonb_typeof(v_fd) <> 'object'
           or jsonb_typeof(v_fd -> 'principal') is distinct from 'number'
           or (v_fd ->> 'principal') !~ '^[0-9]{1,18}$'
           or jsonb_typeof(v_fd -> 'maturity_date') is distinct from 'string'
           or (v_fd ->> 'maturity_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          raise exception 'upsert_daily_snapshot: each fd needs an integer principal and a yyyy-mm-dd maturity_date' using errcode = '22023';
        end if;
        begin
          v_maturity := (v_fd ->> 'maturity_date')::date;
        exception
          when invalid_datetime_format or datetime_field_overflow then
            raise exception 'upsert_daily_snapshot: an fd maturity_date is not a real date' using errcode = '22023';
        end;
        insert into public.fixed_deposits (account_id, user_id, principal, maturity_date)
        values (v_account_id, v_uid, (v_fd ->> 'principal')::bigint, v_maturity);
      end loop;
    end if;

    v_seen := array_append(v_seen, v_account_id);
    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'account_id', v_account_id,
      'bank_account_id', v_linked,
      'source', 'refresh'
    ));
  end loop;

  return jsonb_build_object('daily_record_id', v_record_id, 'accounts', v_results);
end
$$;

revoke all on function public.upsert_daily_snapshot(date, jsonb) from public, anon;
grant execute on function public.upsert_daily_snapshot(date, jsonb) to authenticated;

-- 7. Every row that existed before is still here, unchanged.
do $$
declare
  v_missing bigint;
begin
  if (select count(*) from public.daily_records) <> (select count(*) from public.backup_20261205_daily_records)
     or (select count(*) from public.accounts) <> (select count(*) from public.backup_20261205_accounts)
     or (select count(*) from public.fixed_deposits) <> (select count(*) from public.backup_20261205_fixed_deposits) then
    raise exception 'bank_refresh migration aborted: row counts differ from the backups';
  end if;

  select count(*) into v_missing from (
    select id, user_id, record_date, created_at from public.backup_20261205_daily_records
    except
    select id, user_id, record_date, created_at from public.daily_records
  ) m;
  if v_missing > 0 then
    raise exception 'bank_refresh migration aborted: % daily_records rows differ from the backup', v_missing;
  end if;

  select count(*) into v_missing from (
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at
    from public.backup_20261205_accounts
    except
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at
    from public.accounts
  ) m;
  if v_missing > 0 then
    raise exception 'bank_refresh migration aborted: % accounts rows differ from the backup', v_missing;
  end if;

  select count(*) into v_missing from (
    select id, account_id, user_id, principal, maturity_date, created_at from public.backup_20261205_fixed_deposits
    except
    select id, account_id, user_id, principal, maturity_date, created_at from public.fixed_deposits
  ) m;
  if v_missing > 0 then
    raise exception 'bank_refresh migration aborted: % fixed_deposits rows differ from the backup', v_missing;
  end if;
end
$$;

commit;
