# Purging refresh history older than 10 days

A nightly Supabase Cron (pg_cron) job deletes refresh history older than 10 days: the `refresh_runs` rows and, through their foreign key, their `refresh_steps`. It never touches balances or deposits (`daily_records`, `accounts`, `fixed_deposits` and their backups), configuration (`vault_keys`, `bank_logins`, `bank_accounts`), or the auth and storage schemas.

Supabase Cron is available on every plan, the Free plan included ([Cron](https://supabase.com/docs/guides/cron), [Install](https://supabase.com/docs/guides/cron/install)). Supabase pauses a Free project after a week of inactivity, and a paused project runs no jobs. The first run after the project resumes catches up.

## Set it up on an existing project

The owner does these steps by hand. Nothing in the app or CI runs them.

1. In the Supabase dashboard, open **Integrations > Cron** and enable the `pg_cron` extension. The migration also enables it, so this step only confirms that the module is there.
2. In the **SQL Editor**, run the whole of `supabase/migrations/20261209000000_purge_refresh_history.sql`. It carries its own `begin`/`commit`, so don't wrap it in another transaction. It also drops `backup_paise_20261205_refresh_steps`, the paise migration's copy of refresh steps. The balance backups stay.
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

A fresh install runs `DB_Setup.sql`. Its last section enables pg_cron and creates the same function and job.

## How it decides what to delete

A run is deleted when its `started_at` (the database's clock) and its `record_date` are both more than 10 days old. The exception is a run that is the parent of a younger retry run: it is kept, because deleting a parent deletes its retries too. The app reads at most 6 days back (the login-attempt history), so the purge never removes anything the app still uses.

The job runs as `postgres`, the tables' owner, so row-level security does not apply. The function itself limits what the job can touch:
- its only DELETE is on `refresh_runs`;
- it refuses any keep period under 10 days;
- the API roles (`anon`, `authenticated`, `service_role`) cannot execute it.

The migration also refuses to run, and changes nothing, if the live database has a foreign key from another table into `refresh_runs` or `refresh_steps`, or a trigger on their deletes. That is the live counterpart of the repo test.

`supabase/verify_20261209_purge_refresh_history.sql` runs the purge on a throwaway local Postgres that has pg_cron installed. It seeds parent and retry chains for two users and checks which runs survive and that balance and config rows are untouched. It has not been run yet.

`src/lib/db/__tests__/purge-static.test.ts` checks all of this. It also follows every foreign key in the schema, to prove that a delete on `refresh_runs` reaches no other table.

## Stop or undo

See `supabase/ROLLBACK_20261209_purge_refresh_history.md`.
