# Rollback: 20261205120000_paise_followup

Migration: `supabase/migrations/20261205120000_paise_followup.sql`.
This note is kept outside `supabase/migrations/` on purpose, so no tool ever runs it as a migration. Everything here is for the owner to run by hand, in the Supabase SQL editor or with `psql -v ON_ERROR_STOP=1`, and only after deciding to.

## What the migration leaves behind to roll back with

Three backup tables, taken inside the migration's transaction after the pre-flight checks and before any change:

| Backup | Copy of |
|---|---|
| `public.backup_paise_20261205_accounts` | `public.accounts` (all columns as they were, without `balance_paise`) |
| `public.backup_paise_20261205_fixed_deposits` | `public.fixed_deposits` (without `principal_paise`) |
| `public.backup_paise_20261205_refresh_steps` | `public.refresh_steps` (without `step_order`, `retry_of`). Dropped by migration 20261209000000_purge_refresh_history (refresh history only). |

They have RLS on, no policy, and no grants to `anon`, `authenticated` or `service_role`. `bank_logins` is not backed up: the migration only adds empty columns to it and rewrites no row.

The migration never changes an existing value: it adds columns and fills the new ones. Its last step checks every old row is still present with its old columns unchanged, and that each new paise value is exactly 100 times the rupee value; otherwise the whole transaction aborts. A rollback is therefore only needed to remove the new schema.

## (a) Remove the new schema, keep all data

Drops only objects this migration created. Every row stays, with its rupee columns, which the sync triggers kept correct (to the nearest rupee) up to this point.

What it loses: the paise part of amounts written after the migration (the rupee columns hold them rounded), step order and retry links, and every login cap. After (a), the engine's caps live only in the device cache until this migration is applied again.

```sql
begin;

-- upsert_daily_snapshot goes back to the first migration's body: paste
-- section 6 of supabase/migrations/20261205000000_bank_refresh.sql here
-- (create or replace function public.upsert_daily_snapshot ...). Its grants
-- are unchanged by this migration.

drop trigger if exists bank_logins_cap_rules on public.bank_logins;
drop function if exists public.enforce_bank_login_cap();
alter table public.bank_logins
  drop constraint if exists bank_logins_login_cap_reason_set_at_check,
  drop constraint if exists bank_logins_login_cap_reason_check,
  drop constraint if exists bank_logins_login_mode_cap_check,
  drop column if exists login_cap_blocked_until,
  drop column if exists login_cap_set_at,
  drop column if exists login_cap_reason,
  drop column if exists login_mode_cap;

drop trigger if exists refresh_steps_retry_of_matches_parent on public.refresh_steps;
drop function if exists public.enforce_refresh_step_retry_of();
drop index if exists public.refresh_steps_retry_of_idx;
alter table public.refresh_steps
  drop constraint if exists refresh_steps_retry_of_owner_fkey,
  drop constraint if exists refresh_steps_id_user_id_key,
  drop constraint if exists refresh_steps_run_order_key,
  drop constraint if exists refresh_steps_step_order_check,
  drop column if exists retry_of,
  drop column if exists step_order;

drop trigger if exists fixed_deposits_principal_paise_sync on public.fixed_deposits;
drop trigger if exists accounts_balance_paise_sync on public.accounts;
drop function if exists public.sync_fixed_deposits_principal();
drop function if exists public.sync_accounts_balance();
alter table public.fixed_deposits
  drop constraint if exists fixed_deposits_principal_matches_paise,
  drop column if exists principal_paise;
alter table public.accounts
  drop constraint if exists accounts_balance_matches_paise,
  drop column if exists balance_paise;

commit;
```

Code at or after this migration's commit reads and writes the new columns, so (a) needs that code reverted first. `DB_Setup.sql` would also need its "Paise amounts, step order and retry link, login caps" section removed to match. To apply the migration again after (a), rename or drop the `backup_paise_20261205_*` tables first; the migration stops if they exist.

## (b) Restore amounts from the backups

Not expected to be needed: no old value is changed. If it ever is, the rupee columns can be compared with the backups:

```sql
select a.id, a.balance, b.balance
from public.accounts a join public.backup_paise_20261205_accounts b on b.id = a.id
where a.balance is distinct from b.balance;
```

Rows that differ were changed after the migration by the app (a save or a refresh), not by the migration.

## (c) Drop the backups

Once they are no longer needed:

```sql
drop table if exists public.backup_paise_20261205_refresh_steps; -- already gone once 20261209000000_purge_refresh_history is applied
drop table public.backup_paise_20261205_fixed_deposits;
drop table public.backup_paise_20261205_accounts;
```

## Later: retire the rupee columns

A separate migration, once every client (the deployed web app included) reads and writes `balance_paise` and `principal_paise`:

1. Drop `accounts_balance_paise_sync`, `fixed_deposits_principal_paise_sync` and their functions, and the two `*_matches_paise` check constraints.
2. Remove the `balance` and `principal` keys from `upsert_daily_snapshot`.
3. Drop `accounts.balance` and `fixed_deposits.principal`, or replace each with a generated column (`generated always as (round(balance_paise::numeric / 100)) stored`) if a reader still needs it.
