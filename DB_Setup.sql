 -- Create daily_records table
 CREATE TABLE public.daily_records (
     id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
     user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
     record_date DATE NOT NULL,
     created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
     UNIQUE (user_id, record_date)
 );

 -- Enable Row Level Security for daily_records
 ALTER TABLE public.daily_records ENABLE ROW LEVEL SECURITY;

 -- Policy for daily_records: Users can view their own records
 CREATE POLICY "Users can view their own daily records."
 ON public.daily_records FOR SELECT
 USING (auth.uid() = user_id);

 -- Policy for daily_records: Users can insert their own records
 CREATE POLICY "Users can insert their own daily records."
 ON public.daily_records FOR INSERT
 WITH CHECK (auth.uid() = user_id);

 -- Policy for daily_records: Users can update their own records
 CREATE POLICY "Users can update their own daily records."
 ON public.daily_records FOR UPDATE
 USING (auth.uid() = user_id);

 -- Policy for daily_records: Users can delete their own records
 CREATE POLICY "Users can delete their own daily records."
 ON public.daily_records FOR DELETE
 USING (auth.uid() = user_id);


 -- accounts: one balance row per account per day, under daily_records; the
 -- day's FDs are rows in fixed_deposits. Not the same as bank_accounts (below),
 -- which lists the accounts set up for refresh in Settings. A row refresh has
 -- read is linked to its bank_accounts row by bank_account_id (added further
 -- down); deleting that bank_accounts row sets the link to null and keeps the
 -- balance row. A refresh saves an account only if it already has an accounts
 -- row on that day or a recent earlier day; on a new day it copies that row
 -- (and the last earlier day's other accounts) forward with the values read.
 -- It never creates a row from bank_accounts alone.
 -- Create accounts table
 CREATE TABLE public.accounts (
     id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
     daily_record_id UUID REFERENCES public.daily_records(id) ON DELETE CASCADE NOT NULL,
     user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL, -- Redundant but useful for RLS
     holder_name TEXT NOT NULL,
     bank_name TEXT NOT NULL,
     account_number TEXT NOT NULL,
     balance BIGINT NOT NULL,
     created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
 );

 -- Enable Row Level Security for accounts
 ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;

 -- Policy for accounts: Users can view their own accounts
 CREATE POLICY "Users can view their own accounts."
 ON public.accounts FOR SELECT
 USING (auth.uid() = user_id);

 -- Policy for accounts: Users can insert their own accounts
 CREATE POLICY "Users can insert their own accounts."
 ON public.accounts FOR INSERT
 WITH CHECK (auth.uid() = user_id);

 -- Policy for accounts: Users can update their own accounts
 CREATE POLICY "Users can update their own accounts."
 ON public.accounts FOR UPDATE
 USING (auth.uid() = user_id);

 -- Policy for accounts: Users can delete their own accounts
 CREATE POLICY "Users can delete their own accounts."
 ON public.accounts FOR DELETE
 USING (auth.uid() = user_id);


 -- Create fixed_deposits table
 CREATE TABLE public.fixed_deposits (
     id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
     account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE NOT NULL,
     user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL, -- Redundant but useful for RLS
     principal BIGINT NOT NULL,
     maturity_date DATE NOT NULL,
     created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
 );

 -- Enable Row Level Security for fixed_deposits
 ALTER TABLE public.fixed_deposits ENABLE ROW LEVEL SECURITY;

 -- Policy for fixed_deposits: Users can view their own fixed deposits
 CREATE POLICY "Users can view their own fixed deposits."
 ON public.fixed_deposits FOR SELECT
 USING (auth.uid() = user_id);

 -- Policy for fixed_deposits: Users can insert their own fixed deposits."
 CREATE POLICY "Users can insert their own fixed deposits."
 ON public.fixed_deposits FOR INSERT
 WITH CHECK (auth.uid() = user_id);

 -- Policy for fixed_deposits: Users can update their own fixed deposits."
 CREATE POLICY "Users can update their own fixed deposits."
 ON public.fixed_deposits FOR UPDATE
 USING (auth.uid() = user_id);

 -- Policy for fixed_deposits: Users can delete their own fixed deposits."
 CREATE POLICY "Users can delete their own fixed deposits."
 ON public.fixed_deposits FOR DELETE
 USING (auth.uid() = user_id);


 -- =====================================================================
 -- Bank refresh schema (fresh install). Needs Postgres 15 or later.
 -- Run everything above first, then this section. It creates the same end
 -- state as supabase/migrations/20261205000000_bank_refresh.sql, without the
 -- backups, pre-flight check and row checks that the migration needs for
 -- existing data. An existing database must use the migration instead.
 -- Section numbers below match the migration's.
 -- =====================================================================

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

-- bank_accounts: an account set up in Settings under a bank login (bank_logins,
-- credentials encrypted), used as a refresh target. It holds no balances; those
-- are per-day rows in accounts, linked back by accounts.bank_account_id, which
-- is set to null when this row is deleted. A refresh saves an account only if
-- it already has an accounts row on that day or a recent earlier day; it never
-- creates a row from bank_accounts alone.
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

-- 4. New columns on accounts.
alter table public.accounts add column if not exists bank_account_id uuid;
alter table public.accounts add column if not exists source text not null default 'manual';
alter table public.accounts add column if not exists refreshed_at timestamptz;
alter table public.accounts add constraint accounts_source_check check (source in ('manual', 'refresh', 'carried'));

-- 5. Owner tie for the existing child tables, enforced by triggers: an accounts
-- row must have its daily record's user_id, a fixed_deposits row its account's,
-- and a parent's user_id cannot change. Triggers rather than composite foreign keys, because a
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

 -- =====================================================================
 -- Paise amounts, step order and retry link, login caps (fresh install).
 -- Run after the bank refresh section above. It creates the same end state
 -- as supabase/migrations/20261205120000_paise_followup.sql, without the
 -- backups, pre-flight checks, backfill of existing rows and row checks that
 -- the migration needs for existing data. An existing database must use the
 -- migration instead. Section numbers below match the migration's.
 -- =====================================================================

-- 2. Amounts in paise, kept in step with the rupee columns.
alter table public.accounts add column balance_paise bigint;
alter table public.fixed_deposits add column principal_paise bigint;

alter table public.accounts alter column balance_paise set not null;
alter table public.fixed_deposits alter column principal_paise set not null;

alter table public.accounts add constraint accounts_balance_matches_paise
  check (balance = round(balance_paise::numeric / 100));
alter table public.fixed_deposits add constraint fixed_deposits_principal_matches_paise
  check (principal = round(principal_paise::numeric / 100));

-- Fill whichever column the writer left out. On an UPDATE a changed paise
-- value wins unless the writer also changed the rupees (then the check above
-- decides); a changed rupee value alone sets the paise. Runs as the caller.
create or replace function public.sync_accounts_balance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.balance_paise is null and new.balance is not null then
      new.balance_paise := new.balance * 100;
    elsif new.balance is null and new.balance_paise is not null then
      new.balance := round(new.balance_paise::numeric / 100)::bigint;
    end if;
  elsif new.balance_paise is distinct from old.balance_paise then
    if new.balance is not distinct from old.balance then
      new.balance := round(new.balance_paise::numeric / 100)::bigint;
    end if;
  elsif new.balance is distinct from old.balance then
    new.balance_paise := new.balance * 100;
  end if;
  return new;
end
$$;

create or replace function public.sync_fixed_deposits_principal()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.principal_paise is null and new.principal is not null then
      new.principal_paise := new.principal * 100;
    elsif new.principal is null and new.principal_paise is not null then
      new.principal := round(new.principal_paise::numeric / 100)::bigint;
    end if;
  elsif new.principal_paise is distinct from old.principal_paise then
    if new.principal is not distinct from old.principal then
      new.principal := round(new.principal_paise::numeric / 100)::bigint;
    end if;
  elsif new.principal is distinct from old.principal then
    new.principal_paise := new.principal * 100;
  end if;
  return new;
end
$$;

create trigger accounts_balance_paise_sync
  before insert or update of balance, balance_paise on public.accounts
  for each row execute function public.sync_accounts_balance();
create trigger fixed_deposits_principal_paise_sync
  before insert or update of principal, principal_paise on public.fixed_deposits
  for each row execute function public.sync_fixed_deposits_principal();

-- 3. Step order and retry link.
alter table public.refresh_steps add column step_order integer;
alter table public.refresh_steps add column retry_of uuid;

alter table public.refresh_steps alter column step_order set not null;
alter table public.refresh_steps add constraint refresh_steps_step_order_check check (step_order between 0 and 9999);
alter table public.refresh_steps add constraint refresh_steps_run_order_key unique (run_id, step_order);
alter table public.refresh_steps add constraint refresh_steps_id_user_id_key unique (id, user_id);
alter table public.refresh_steps add constraint refresh_steps_retry_of_owner_fkey
  foreign key (retry_of, user_id) references public.refresh_steps(id, user_id)
  on delete set null (retry_of);
create index refresh_steps_retry_of_idx on public.refresh_steps(retry_of, user_id);

-- A step may name as retry_of only the same step (login, account and kind) of
-- its run's parent run. Runs as the caller, so RLS limits what it can see.
create or replace function public.enforce_refresh_step_retry_of()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.retry_of is null then
    return new;
  end if;
  if not exists (
    select 1
    from public.refresh_steps p
    join public.refresh_runs r on r.parent_run_id = p.run_id and r.user_id = p.user_id
    where p.id = new.retry_of and p.user_id = new.user_id
      and r.id = new.run_id
      and p.bank_login_id = new.bank_login_id
      and p.bank_account_id is not distinct from new.bank_account_id
      and p.kind = new.kind
  ) then
    raise exception 'retry_of must name the same step of the parent run' using errcode = '23503';
  end if;
  return new;
end
$$;

create trigger refresh_steps_retry_of_matches_parent
  before insert or update of retry_of, run_id, bank_login_id, bank_account_id, kind on public.refresh_steps
  for each row execute function public.enforce_refresh_step_retry_of();

-- 4. Per-login cap (the refresh engine's login policy). login_mode_cap is the
-- highest login mode the engine may use, null for no cap; the engine runs the
-- lowest of login_mode, the bank adapter's maximum and this cap.
-- login_cap_blocked_until is the end of the cool-off; login_cap_reason and
-- login_cap_set_at say why and when the cap was last set (kept after a raise,
-- as the last security prompt). The owner-only RLS policy on bank_logins
-- covers these columns.
alter table public.bank_logins add column login_mode_cap text;
alter table public.bank_logins add column login_cap_reason text;
alter table public.bank_logins add column login_cap_set_at timestamptz;
alter table public.bank_logins add column login_cap_blocked_until timestamptz;

alter table public.bank_logins add constraint bank_logins_login_mode_cap_check
  check (login_mode_cap is null or login_mode_cap in ('user_types', 'autofill', 'auto'));
alter table public.bank_logins add constraint bank_logins_login_cap_reason_check
  check (login_cap_reason is null or login_cap_reason in ('security_prompt'));
alter table public.bank_logins add constraint bank_logins_login_cap_reason_set_at_check
  check ((login_cap_reason is null) = (login_cap_set_at is null));

-- Lowering a cap or lengthening its cool-off is allowed; a running cool-off is
-- never shortened. A lowered cap (a lower mode than before, on
-- insert or update) gets a cool-off ending at least 7 days from the
-- database's own clock (whole milliseconds), the engine's cool-off, so a
-- client clock that runs behind cannot store one that has already ended.
-- Times are compared in whole milliseconds with 1 ms of slack, so a client
-- writing back the end it read is never refused for its time parsing; such a
-- write keeps the stored end, so the slack cannot add up over writes.
-- Raising the cap (a higher mode, or none), or ending the cool-off early, is
-- refused with SQLSTATE BR001 while login_cap_blocked_until is in the future,
-- whoever asks: the engine's raise rule, enforced where every client meets it.
-- A new cool-off may reach at most 30 days ahead. Runs as the caller.
create or replace function public.enforce_bank_login_cap()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old_rank integer;
  v_new_rank integer;
begin
  v_new_rank := case new.login_mode_cap when 'user_types' then 0 when 'autofill' then 1 when 'auto' then 2 else 3 end;
  if tg_op = 'INSERT' then
    v_old_rank := 3;
  else
    v_old_rank := case old.login_mode_cap when 'user_types' then 0 when 'autofill' then 1 when 'auto' then 2 else 3 end;
  end if;
  if v_new_rank < v_old_rank then
    -- Whole milliseconds, as clients read and write them, so writing the
    -- stored value back is never taken for a shorter cool-off.
    new.login_cap_blocked_until := greatest(new.login_cap_blocked_until, date_trunc('milliseconds', now()) + interval '7 days');
  end if;
  if new.login_cap_blocked_until > now() + interval '30 days'
     and (tg_op = 'INSERT' or new.login_cap_blocked_until is distinct from old.login_cap_blocked_until) then
    raise exception 'a login cap cool-off can reach at most 30 days ahead' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    return new;
  end if;
  if old.login_cap_blocked_until > now()
     and (v_new_rank > v_old_rank
          or new.login_cap_blocked_until is null
          or date_trunc('milliseconds', new.login_cap_blocked_until)
             < date_trunc('milliseconds', old.login_cap_blocked_until) - interval '1 millisecond') then
    raise exception 'this login''s cap cannot be raised until its cool-off ends'
      using errcode = 'BR001', hint = 'The cool-off ends at bank_logins.login_cap_blocked_until.';
  end if;
  if old.login_cap_blocked_until > now() then
    new.login_cap_blocked_until := greatest(new.login_cap_blocked_until, old.login_cap_blocked_until);
  end if;
  return new;
end
$$;

create trigger bank_logins_cap_rules
  before insert or update of login_mode_cap, login_cap_blocked_until on public.bank_logins
  for each row execute function public.enforce_bank_login_cap();

-- 5. upsert_daily_snapshot(p_date, p_accounts) in paise. Same behaviour as
-- the first version, except for amounts. Each element:
--   {"bank_account_id": uuid|null, "holder_name", "bank_name", "account_number",
--    "balance_paise": integer, "fds": [{"principal_paise": integer, "maturity_date": "yyyy-mm-dd"}]}
-- The first version's whole-rupee keys ("balance", "principal") are still
-- accepted and stored times 100; an element or FD may carry one key or the
-- other, not both. Balances may be negative; principals may not. The function
-- writes only the paise columns; the sync triggers fill the rupee columns.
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
  v_balance_paise bigint;
  v_principal_paise bigint;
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

    if v_item ? 'balance_paise' then
      if v_item ? 'balance' then
        raise exception 'upsert_daily_snapshot: give balance_paise or balance, not both' using errcode = '22023';
      end if;
      if jsonb_typeof(v_item -> 'balance_paise') is distinct from 'number'
         or (v_item ->> 'balance_paise') !~ '^-?[0-9]{1,18}$' then
        raise exception 'upsert_daily_snapshot: balance_paise must be an integer' using errcode = '22023';
      end if;
      v_balance_paise := (v_item ->> 'balance_paise')::bigint;
    else
      if jsonb_typeof(v_item -> 'balance') is distinct from 'number'
         or (v_item ->> 'balance') !~ '^-?[0-9]{1,16}$' then
        raise exception 'upsert_daily_snapshot: balance_paise (or balance in whole rupees) must be an integer' using errcode = '22023';
      end if;
      v_balance_paise := (v_item ->> 'balance')::bigint * 100;
    end if;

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
        daily_record_id, user_id, holder_name, bank_name, account_number, balance_paise,
        bank_account_id, source, refreshed_at
      )
      values (
        v_record_id, v_uid, v_holder_name, v_bank_name, v_account_number, v_balance_paise,
        v_bank_account_id, 'refresh', now()
      )
      returning id into v_account_id;
      v_linked := v_bank_account_id;
    else
      update public.accounts a
      set holder_name = v_holder_name,
          bank_name = v_bank_name,
          account_number = v_account_number,
          balance_paise = v_balance_paise,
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
           or jsonb_typeof(v_fd -> 'maturity_date') is distinct from 'string'
           or (v_fd ->> 'maturity_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          raise exception 'upsert_daily_snapshot: each fd needs an integer principal_paise and a yyyy-mm-dd maturity_date' using errcode = '22023';
        end if;
        if v_fd ? 'principal_paise' then
          if v_fd ? 'principal' then
            raise exception 'upsert_daily_snapshot: give principal_paise or principal, not both' using errcode = '22023';
          end if;
          if jsonb_typeof(v_fd -> 'principal_paise') is distinct from 'number'
             or (v_fd ->> 'principal_paise') !~ '^[0-9]{1,18}$' then
            raise exception 'upsert_daily_snapshot: each fd needs an integer principal_paise and a yyyy-mm-dd maturity_date' using errcode = '22023';
          end if;
          v_principal_paise := (v_fd ->> 'principal_paise')::bigint;
        else
          if jsonb_typeof(v_fd -> 'principal') is distinct from 'number'
             or (v_fd ->> 'principal') !~ '^[0-9]{1,16}$' then
            raise exception 'upsert_daily_snapshot: each fd needs an integer principal_paise and a yyyy-mm-dd maturity_date' using errcode = '22023';
          end if;
          v_principal_paise := (v_fd ->> 'principal')::bigint * 100;
        end if;
        begin
          v_maturity := (v_fd ->> 'maturity_date')::date;
        exception
          when invalid_datetime_format or datetime_field_overflow then
            raise exception 'upsert_daily_snapshot: an fd maturity_date is not a real date' using errcode = '22023';
        end;
        insert into public.fixed_deposits (account_id, user_id, principal_paise, maturity_date)
        values (v_account_id, v_uid, v_principal_paise, v_maturity);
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

 -- =====================================================================
 -- Nightly purge of refresh history older than 10 days (fresh install).
 -- Run after the paise section above. Needs the pg_cron extension, which
 -- Supabase provides on every plan (this section enables it; so does
 -- Integrations > Cron). It creates the same end state as
 -- supabase/migrations/20261209000000_purge_refresh_history.sql, without the
 -- guard and the backup drop. The purge deletes only refresh_runs (their
 -- refresh_steps follow by cascade); it never touches balances, deposits or
 -- configuration. See docs/purge-refresh-history.md. Section numbers below
 -- match the migration's.
 -- =====================================================================

-- 1. Supabase Cron.
create extension if not exists pg_cron with schema pg_catalog;

-- 2. The purge. Runs as the caller; only the cron job (as the tables' owner) calls it.
create or replace function public.purge_refresh_history(p_keep_days integer default 10)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_cutoff timestamptz;
  v_cutoff_date date;
  v_runs integer;
begin
  if p_keep_days is null or p_keep_days < 10 or p_keep_days > 3650 then
    raise exception 'purge_refresh_history: p_keep_days must be 10 to 3650' using errcode = '22023';
  end if;
  v_cutoff := now() - make_interval(days => p_keep_days);
  v_cutoff_date := current_date - p_keep_days;

  with recursive keep as (
    select r.id, r.parent_run_id, r.user_id
    from public.refresh_runs r
    where r.started_at >= v_cutoff or r.record_date >= v_cutoff_date
    union
    select p.id, p.parent_run_id, p.user_id
    from public.refresh_runs p
    join keep k on p.id = k.parent_run_id and p.user_id = k.user_id
  ), gone as (
    delete from public.refresh_runs r
    where r.started_at < v_cutoff and r.record_date < v_cutoff_date
      and not exists (select 1 from keep k where k.id = r.id and k.user_id = r.user_id)
    returning r.id
  )
  select count(*) into v_runs from gone;

  return jsonb_build_object('runs_deleted', v_runs);
end
$$;

revoke all on function public.purge_refresh_history(integer) from public, anon, authenticated, service_role;

-- 3. Nightly at 21:30 UTC (03:00 IST). Scheduling the same name again updates the job.
select cron.schedule('purge-refresh-history', '30 21 * * *', $$select public.purge_refresh_history(10)$$);
