-- Paise amounts, refresh step order and retry link, and per-login caps
-- (additive). Follows 20261205000000_bank_refresh.sql, which must already be
-- applied.
--
-- What this does, in one transaction. It first stops unless the server is
-- Postgres 15 or later, the bank-refresh migration is applied and this one is
-- not, then locks accounts, fixed_deposits, bank_logins and refresh_steps
-- against all access, and runs the numbered sections below:
--   0. Aborts with counts if a stored rupee amount is too large to hold in
--      paise (more than 92233720368547758 rupees).
--   1. Backs up the three tables whose rows it rewrites
--      (backup_paise_20261205_accounts, _fixed_deposits, _refresh_steps),
--      locked down from the API like the first migration's backups.
--   2. Adds accounts.balance_paise and fixed_deposits.principal_paise, filled
--      with the rupee amount times 100 (exact). The rupee columns stay, and a
--      trigger keeps both in step until they are retired (see below).
--   3. Adds refresh_steps.step_order (position in the run) and
--      refresh_steps.retry_of (the parent run's step that a retry repeats).
--   4. Adds the login cap to bank_logins (login_mode_cap, login_cap_reason,
--      login_cap_set_at, login_cap_blocked_until), with a trigger that lets
--      anyone lower a cap but refuses to raise it, or shorten its cool-off,
--      while the cool-off runs.
--   5. Replaces upsert_daily_snapshot so it takes paise (balance_paise,
--      principal_paise); the rupee keys of the first version still work.
--   6. Checks that every pre-existing row is still present, its old columns
--      unchanged, and its paise exactly 100 times its rupees.
--
-- Keeping old and new amount columns consistent. The deployed web app writes
-- and reads only balance and principal, in whole rupees; new code writes
-- balance_paise and principal_paise. A BEFORE INSERT OR UPDATE trigger on each
-- table fills the column the writer left out: rupees times 100 into paise, or
-- paise rounded to the nearest rupee (halves away from zero) into rupees. A
-- check constraint then requires rupees = round(paise / 100) on every row, so
-- the two can never disagree. An insert that sets both must set them
-- consistently or the row is refused. An update is judged by what changed: a
-- changed paise value sets the rupees; changed rupees with the paise left at
-- their stored value set the paise; both changed must agree. Rupees are exact whenever the paise are
-- whole rupees; otherwise the rupee column shows the rounded value, which is
-- the most the old column can hold. Until the web app writes paise, its save
-- of a day (delete the day's rows, insert them again in whole rupees) replaces
-- that day's paise with whole rupees, and, as since the first migration, drops
-- the rows' bank_account_id, source and refreshed_at. Apply this migration
-- before deploying any build that reads the new columns.
--
-- Retiring the rupee columns later (a separate migration, after every client
-- reads and writes paise): drop the two sync triggers and their functions, the
-- two check constraints and the rupee keys in upsert_daily_snapshot, then drop
-- accounts.balance and fixed_deposits.principal (or keep them as generated
-- columns if anything still reads them).
--
-- Nothing here drops, truncates or deletes existing data. The only DELETE is
-- in upsert_daily_snapshot, unchanged from the first version: it removes only
-- the FD rows of the one account being saved, for the calling user, inside the
-- same transaction as their replacement.
--
-- Apply with the Supabase SQL editor or `psql -v ON_ERROR_STOP=1 -f <this
-- file>`, at a quiet time: the locks hold four tables until the commit
-- (seconds). If they are busy for 10 seconds the lock times out and nothing
-- changes. The file carries its own BEGIN/COMMIT; do not wrap it in another
-- transaction. Undo: supabase/ROLLBACK_20261205_paise_followup.md.

begin;

do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'paise migration needs Postgres 15 or later. Nothing was changed.';
  end if;
  if to_regclass('public.bank_logins') is null or to_regclass('public.refresh_steps') is null
     or to_regclass('public.refresh_runs') is null or to_regclass('public.bank_accounts') is null
     or to_regprocedure('public.upsert_daily_snapshot(date,jsonb)') is null then
    raise exception 'paise migration needs 20261205000000_bank_refresh applied first. Nothing was changed.';
  end if;
  if to_regclass('public.backup_paise_20261205_accounts') is not null
     or exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'accounts' and column_name = 'balance_paise') then
    raise exception 'paise migration is already applied. Nothing was changed.';
  end if;
end
$$;

set local lock_timeout = '10s';
lock table public.accounts, public.fixed_deposits, public.bank_logins, public.refresh_steps in access exclusive mode;

-- 0. Pre-flight guard: every rupee amount must fit in bigint once multiplied by 100.
do $$
declare
  v_accounts bigint;
  v_fds bigint;
begin
  select count(*) into v_accounts from public.accounts
  where balance not between -92233720368547758 and 92233720368547758;
  select count(*) into v_fds from public.fixed_deposits
  where principal not between -92233720368547758 and 92233720368547758;
  if v_accounts > 0 or v_fds > 0 then
    raise exception 'paise migration aborted: % accounts rows and % fixed_deposits rows hold an amount too large for paise. Nothing was changed.',
      v_accounts, v_fds;
  end if;
end
$$;

-- 1. Backups of the tables whose rows this migration rewrites. RLS on with no
-- policy and all API grants revoked (service_role included), so only the
-- database owner can read them.
create table public.backup_paise_20261205_accounts as table public.accounts;
create table public.backup_paise_20261205_fixed_deposits as table public.fixed_deposits;
create table public.backup_paise_20261205_refresh_steps as table public.refresh_steps;

alter table public.backup_paise_20261205_accounts enable row level security;
alter table public.backup_paise_20261205_fixed_deposits enable row level security;
alter table public.backup_paise_20261205_refresh_steps enable row level security;

revoke all on table public.backup_paise_20261205_accounts from public, anon, authenticated, service_role;
revoke all on table public.backup_paise_20261205_fixed_deposits from public, anon, authenticated, service_role;
revoke all on table public.backup_paise_20261205_refresh_steps from public, anon, authenticated, service_role;

comment on table public.backup_paise_20261205_accounts is 'Backup taken by migration 20261205120000_paise_followup. Remove it once it is no longer needed.';
comment on table public.backup_paise_20261205_fixed_deposits is 'Backup taken by migration 20261205120000_paise_followup. Remove it once it is no longer needed.';
comment on table public.backup_paise_20261205_refresh_steps is 'Backup taken by migration 20261205120000_paise_followup. Remove it once it is no longer needed.';

-- 2. Amounts in paise, kept in step with the rupee columns.
alter table public.accounts add column balance_paise bigint;
alter table public.fixed_deposits add column principal_paise bigint;

update public.accounts set balance_paise = balance * 100;
update public.fixed_deposits set principal_paise = principal * 100;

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

-- 3. Step order and retry link. Existing steps (none are expected yet) get an
-- order close to the one the engine plans: by login, the login step first,
-- then each account's balance before its fds.
alter table public.refresh_steps add column step_order integer;
alter table public.refresh_steps add column retry_of uuid;

update public.refresh_steps s
set step_order = o.n
from (
  select st.id, (row_number() over (
    partition by st.run_id
    order by coalesce(l.sort_order, 0), st.bank_login_id,
             case st.kind when 'login' then 0 else 1 end,
             st.bank_account_id nulls first,
             case st.kind when 'login' then 0 when 'balance' then 1 else 2 end,
             st.id
  ) - 1)::integer as n
  from public.refresh_steps st
  left join public.bank_logins l on l.id = st.bank_login_id and l.user_id = st.user_id
) o
where o.id = s.id;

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

-- 6. Every row that existed before is still here, its old columns unchanged,
-- its paise exactly 100 times its rupees.
do $$
declare
  v_missing bigint;
begin
  if (select count(*) from public.accounts) <> (select count(*) from public.backup_paise_20261205_accounts)
     or (select count(*) from public.fixed_deposits) <> (select count(*) from public.backup_paise_20261205_fixed_deposits)
     or (select count(*) from public.refresh_steps) <> (select count(*) from public.backup_paise_20261205_refresh_steps) then
    raise exception 'paise migration aborted: row counts differ from the backups';
  end if;

  select count(*) into v_missing from (
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at,
           bank_account_id, source, refreshed_at
    from public.backup_paise_20261205_accounts
    except
    select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at,
           bank_account_id, source, refreshed_at
    from public.accounts
  ) m;
  if v_missing > 0 then
    raise exception 'paise migration aborted: % accounts rows differ from the backup', v_missing;
  end if;

  select count(*) into v_missing from (
    select id, account_id, user_id, principal, maturity_date, created_at from public.backup_paise_20261205_fixed_deposits
    except
    select id, account_id, user_id, principal, maturity_date, created_at from public.fixed_deposits
  ) m;
  if v_missing > 0 then
    raise exception 'paise migration aborted: % fixed_deposits rows differ from the backup', v_missing;
  end if;

  select count(*) into v_missing from (
    select id, user_id, run_id, bank_login_id, bank_account_id, kind, status, error_code, started_at, finished_at
    from public.backup_paise_20261205_refresh_steps
    except
    select id, user_id, run_id, bank_login_id, bank_account_id, kind, status, error_code, started_at, finished_at
    from public.refresh_steps
  ) m;
  if v_missing > 0 then
    raise exception 'paise migration aborted: % refresh_steps rows differ from the backup', v_missing;
  end if;

  select count(*) into v_missing
  from public.accounts a join public.backup_paise_20261205_accounts b on b.id = a.id
  where a.balance_paise is distinct from b.balance * 100;
  if v_missing > 0 then
    raise exception 'paise migration aborted: % accounts rows have balance_paise other than 100 times balance', v_missing;
  end if;

  select count(*) into v_missing
  from public.fixed_deposits f join public.backup_paise_20261205_fixed_deposits b on b.id = f.id
  where f.principal_paise is distinct from b.principal * 100;
  if v_missing > 0 then
    raise exception 'paise migration aborted: % fixed_deposits rows have principal_paise other than 100 times principal', v_missing;
  end if;
end
$$;

commit;
