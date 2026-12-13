# Purging refresh history older than 10 days

A nightly Supabase Cron (`pg_cron`) job deletes refresh history older than 10 days.

- It deletes `refresh_runs` rows. Their `refresh_steps` go with them through the foreign key.
- It never touches:
  - balances or deposits: `daily_records`, `accounts`, `fixed_deposits` and their backups
  - configuration: `vault_keys`, `bank_logins`, `bank_accounts`
  - the auth and storage schemas.

Supabase Cron is on every plan, the Free plan included ([Cron](https://supabase.com/docs/guides/cron), [Install](https://supabase.com/docs/guides/cron/install)).
Supabase pauses a Free project after a week of inactivity, and a paused project runs no jobs.
The first run after the project resumes catches up.

## Set it up on an existing project

The owner does these steps by hand. Nothing in the app or CI runs them.

1. In the Supabase dashboard, open **Integrations > Cron** and enable the `pg_cron` extension.
   - The migration also enables it, so this step only confirms that the module is there.
2. In the **SQL Editor**, run all of `supabase/migrations/20261209000000_purge_refresh_history.sql`.
   - It has its own `begin` and `commit`, so do not wrap it in another transaction.
   - It also drops `backup_paise_20261205_refresh_steps`, the paise migration's copy of the refresh steps. The balance backups stay.
3. Check the job:
   ```sql
   select jobname, schedule, command, active from cron.job where jobname = 'purge-refresh-history';
   ```
   Expect one row: `30 21 * * *` (03:00 IST), `select public.purge_refresh_history(10)`, active `true`.
4. Optional: purge now instead of waiting for the night.
   ```sql
   select public.purge_refresh_history(10);
   ```
   This returns `{"runs_deleted": n}`.
5. The next day, check the run:
   ```sql
   select status, return_message, start_time, end_time
   from cron.job_run_details
   where jobid = (select jobid from cron.job where jobname = 'purge-refresh-history')
   order by start_time desc limit 5;
   ```

A fresh install runs `DB_Setup.sql` instead. Its last section enables `pg_cron` and creates the same function and job.

## How it decides what to delete

- A run is deleted when both of these are more than 10 days old:
  - its `started_at`, from the database's clock
  - its `record_date`.
- A run that is the parent of a younger retry run is kept, because deleting a parent deletes its retries too.
- The app reads at most 6 days back (the login-attempt history). So the purge never removes anything the app still uses.

The job runs as `postgres`, the tables' owner, so row-level security does not apply.
The function itself limits what the job can touch:

- Its only DELETE is on `refresh_runs`.
- It refuses a keep period under 10 days, or over 3650 days.
- The API roles (`anon`, `authenticated`, `service_role`) cannot run it.

The migration also refuses to run, and changes nothing, when the live database has either of these:

- a foreign key from another table into `refresh_runs` or `refresh_steps`
- a trigger on their deletes.

That check is the live version of the Jest test `purge-static.test.ts`.

## Tests

- `supabase/verify_20261209_purge_refresh_history.sql` runs the purge on a throwaway local Postgres that has `pg_cron`.
  - It seeds parent and retry chains for two users.
  - It checks which runs survive, and that balance and config rows are untouched.
  - It has not been run yet.
- `purge-static.test.ts` (`src/lib/db/__tests__`) checks the migration's text in Jest.
  - It checks the guard, the one DELETE, the 10-day floor, the nightly schedule, and that the API roles cannot run the function.
  - It checks that the purge keeps the parent of a younger run.
  - It checks that `DB_Setup.sql` matches the migration.
  - It also follows every foreign key in the schema, to prove that a delete on `refresh_runs` reaches no other table.

## Stop or undo

See `supabase/ROLLBACK_20261209_purge_refresh_history.md`.
