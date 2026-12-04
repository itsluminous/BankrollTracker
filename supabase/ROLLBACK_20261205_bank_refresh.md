# Rollback: 20261205000000_bank_refresh

Migration: `supabase/migrations/20261205000000_bank_refresh.sql`.
This note is kept outside `supabase/migrations/` on purpose, so no tool ever runs it as a migration. Everything here is for kupraki to run by hand, in the Supabase SQL editor or with `psql -v ON_ERROR_STOP=1`, and only after deciding to.

## What the migration leaves behind to roll back with

Three backup tables, taken inside the migration's transaction after the pre-flight guard and before any change:

| Backup | Copy of | Columns |
|---|---|---|
| `public.backup_20261205_daily_records` | `public.daily_records` | id, user_id, record_date, created_at |
| `public.backup_20261205_accounts` | `public.accounts` | id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at |
| `public.backup_20261205_fixed_deposits` | `public.fixed_deposits` | id, account_id, user_id, principal, maturity_date, created_at |

They have RLS on, no policy, and no grants to `anon`, `authenticated` or `service_role`, so the app, the REST API and server code holding the service key cannot read them. The SQL editor (as `postgres`) can.

They are not tied to `auth.users`, so deleting a user later does not remove that user's rows from the backups; drop the backups (c) before deleting a user if that matters.

The migration itself never deletes or rewrites an existing row; its last step checks every old row is still present and unchanged and aborts the whole transaction otherwise. So a rollback is usually only needed to remove the new schema, not to recover data.

## (a) Remove the new schema, keep all data in the original tables

This drops only objects the migration created. It keeps the three original tables, every row in them (including rows the app or the upsert function wrote after the migration), and the backups.

What it loses: anything stored in the five new tables (encrypted bank logins, the vault key, refresh history) and the `source`, `refreshed_at` and `bank_account_id` values on `accounts`.

```sql
begin;

revoke all on function public.upsert_daily_snapshot(date, jsonb) from authenticated;
drop function if exists public.upsert_daily_snapshot(date, jsonb);

-- Owner-tie triggers and their functions on the original tables.
drop trigger if exists fixed_deposits_owner_matches_account on public.fixed_deposits;
drop trigger if exists accounts_owner_matches_day on public.accounts;
drop trigger if exists daily_records_owner_immutable on public.daily_records;
drop function if exists public.enforce_fixed_deposits_owner();
drop function if exists public.enforce_accounts_owner();
drop function if exists public.enforce_daily_records_owner();

-- New constraints and indexes on accounts. The original foreign keys stay.
alter table public.accounts drop constraint if exists accounts_bank_account_owner_fkey;
alter table public.accounts drop constraint if exists accounts_source_check;
drop index if exists public.accounts_daily_record_bank_account_key;
drop index if exists public.accounts_daily_record_idx;
drop index if exists public.accounts_bank_account_idx;

alter table public.accounts
  drop column if exists refreshed_at,
  drop column if exists source,
  drop column if exists bank_account_id;

-- New tables, children first. Their policies and indexes go with them.
drop table if exists public.refresh_steps;
drop table if exists public.refresh_runs;
drop table if exists public.bank_accounts;
drop table if exists public.bank_logins;
drop table if exists public.vault_keys;

-- Optional: give back the privileges Supabase grants by default, which the
-- migration revoked from the original tables.
grant truncate, references, trigger on table public.daily_records, public.accounts, public.fixed_deposits
  to anon, authenticated;

commit;
```

After (a), the app's existing screens work as before the migration (they never used the new objects). `DB_Setup.sql` would also need its "Bank refresh schema (fresh install)" section removed to match.

To apply the migration again after (a), first move the old backups out of the way (rename them, or drop them as in (c) once they are no longer needed): the migration creates `backup_20261205_*` and stops if they already exist. If the migration was ever recorded by the Supabase CLI, also delete its row from `supabase_migrations.schema_migrations`; when it was applied with the SQL editor or psql, there is no such row.

## (b) Restore the original tables' contents from the backups

Only if the data in `daily_records`, `accounts` or `fixed_deposits` is wrong and must go back to the moment the migration ran. This replaces their contents: every day saved or refreshed after the migration is lost. Take a Supabase dashboard backup first.

It works whether or not (a) has run, because it lists the original columns explicitly. Rows of users deleted since the migration are skipped (their auth.users row is gone), so the counts are checked against the backups' rows for users that still exist. If (a) has not run, restored `accounts` rows get `source = 'manual'` and no link, exactly as the migration left them.

```sql
begin;

lock table public.daily_records, public.accounts, public.fixed_deposits in access exclusive mode;

-- Children first (the cascades would remove them anyway).
delete from public.fixed_deposits;
delete from public.accounts;
delete from public.daily_records;

-- Parents first.
insert into public.daily_records (id, user_id, record_date, created_at)
select id, user_id, record_date, created_at
from public.backup_20261205_daily_records b
where exists (select 1 from auth.users u where u.id = b.user_id);

insert into public.accounts (id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at)
select id, daily_record_id, user_id, holder_name, bank_name, account_number, balance, created_at
from public.backup_20261205_accounts b
where exists (select 1 from auth.users u where u.id = b.user_id);

insert into public.fixed_deposits (id, account_id, user_id, principal, maturity_date, created_at)
select id, account_id, user_id, principal, maturity_date, created_at
from public.backup_20261205_fixed_deposits b
where exists (select 1 from auth.users u where u.id = b.user_id);

do $$
begin
  if (select count(*) from public.daily_records)
       <> (select count(*) from public.backup_20261205_daily_records b where exists (select 1 from auth.users u where u.id = b.user_id))
     or (select count(*) from public.accounts)
       <> (select count(*) from public.backup_20261205_accounts b where exists (select 1 from auth.users u where u.id = b.user_id))
     or (select count(*) from public.fixed_deposits)
       <> (select count(*) from public.backup_20261205_fixed_deposits b where exists (select 1 from auth.users u where u.id = b.user_id)) then
    raise exception 'restore aborted: counts do not match the backups';
  end if;
end
$$;

commit;
```

## (c) The backups stay

Neither (a) nor (b) removes the backups. They stay until kupraki decides they are no longer needed (for example after two weeks of normal use), and then:

```sql
drop table public.backup_20261205_fixed_deposits;
drop table public.backup_20261205_accounts;
drop table public.backup_20261205_daily_records;
```
