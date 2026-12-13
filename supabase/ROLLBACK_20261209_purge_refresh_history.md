# Rollback: 20261209000000_purge_refresh_history

Migration: `supabase/migrations/20261209000000_purge_refresh_history.sql`.

- This note lives outside `supabase/migrations/` on purpose, so no tool ever runs it as a migration.
- The owner runs it by hand, in the Supabase SQL editor, and only after deciding to.

## Stop the purge and remove what the migration added

```sql
begin;
select cron.unschedule('purge-refresh-history');
drop function if exists public.purge_refresh_history(integer);
commit;
```

Leave the `pg_cron` extension enabled unless nothing else uses it.
Disabling it (`drop extension pg_cron;`, or the dashboard toggle) deletes every cron job.

## What cannot be undone

- Refresh runs and steps that a purge already deleted are gone.
  - They are operational history only.
  - No balance, deposit or configuration row depends on them.
- The migration dropped `backup_paise_20261205_refresh_steps`, on the owner's decision.
  - It held only the refresh steps as they were before the paise migration.
  - Its balance companions (`backup_paise_20261205_accounts`, `backup_paise_20261205_fixed_deposits`) and the `backup_20261205_*` tables are untouched.
