-- Nightly purge of refresh history older than 10 days (additive). Follows
-- 20261205120000_paise_followup.sql, which must already be applied.
--
-- What this does, in one transaction. It first stops unless the server is
-- Postgres 15 or later, the bank-refresh tables exist, the pg_cron extension
-- is installed on the server, and the live schema matches the repo's: no
-- other table has a foreign key to refresh_runs or refresh_steps and no
-- trigger fires on their deletes (nor on step updates, apart from the
-- schema's own retry_of check). Then:
--   1. Enables pg_cron (Supabase Cron), as Supabase documents it. On Supabase
--      it can also be enabled under Integrations > Cron; if it already is,
--      this statement does nothing.
--   2. Creates public.purge_refresh_history(p_keep_days), which deletes
--      refresh_runs older than p_keep_days (at least 10). Their refresh_steps
--      go with them (refresh_steps_run_owner_fkey, on delete cascade), and a
--      kept step that retried a deleted one has its retry_of set to null
--      (refresh_steps_retry_of_owner_fkey). Nothing else is written.
--   3. Schedules it nightly at 21:30 UTC (03:00 IST) as the job
--      purge-refresh-history, keeping 10 days.
--   4. Drops backup_paise_20261205_refresh_steps, the paise migration's copy
--      of refresh steps (refresh history, not balances; approved by the owner).
--
-- What it never touches: daily_records, accounts and fixed_deposits (balance
-- and deposit history), their backups, vault_keys, bank_logins and
-- bank_accounts (configuration), and the auth and storage schemas. The
-- function's only DELETE is on refresh_runs, and no foreign key from any of
-- those tables points at refresh_runs or refresh_steps, so the cascade stops
-- there (checked by src/lib/db/__tests__/purge-static.test.ts).
--
-- Which runs go. A run is deleted when both its started_at (the database's
-- clock, set on insert) and its record_date (the device's date) are more than
-- p_keep_days old, unless it is an ancestor of a run that is not: deleting a
-- parent run cascades to its retry runs (refresh_runs_parent_owner_fkey), so
-- every parent of a younger run is kept. The app reads at most the record
-- date, the day after and 6 days before (src/lib/refresh/attempts.ts), so 10
-- days never removes a run it still reads.
--
-- Scope. The job runs as the role that scheduled it (postgres, the tables'
-- owner), so row level security does not apply and every user's runs are in
-- reach. The function itself is the scope: it names one table, refuses a keep
-- period under 10 days, and no API role may execute it.
--
-- A failed run deletes nothing (the function is one statement inside the
-- job's transaction); pg_cron records it in cron.job_run_details and runs it
-- again the next night. A Free project that Supabase has paused runs no jobs;
-- the first run after it resumes deletes the whole backlog.
--
-- Apply with the Supabase SQL editor or `psql -v ON_ERROR_STOP=1 -f <this
-- file>`. The file carries its own BEGIN/COMMIT; do not wrap it in another
-- transaction. Setup and checks: docs/purge-refresh-history.md. Undo:
-- supabase/ROLLBACK_20261209_purge_refresh_history.md.

begin;

do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'purge migration needs Postgres 15 or later. Nothing was changed.';
  end if;
  if to_regclass('public.refresh_runs') is null or to_regclass('public.refresh_steps') is null then
    raise exception 'purge migration needs 20261205000000_bank_refresh applied first. Nothing was changed.';
  end if;
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise exception 'purge migration needs the pg_cron extension, which is not installed on this server. Nothing was changed.';
  end if;
  -- The live schema must match the repo's: no other table may hang off refresh
  -- history by a foreign key, and no trigger may act on its deletes.
  if exists (
    select 1 from pg_constraint c
    where c.contype = 'f'
      and c.confrelid in (to_regclass('public.refresh_runs'), to_regclass('public.refresh_steps'))
      and c.conrelid not in (to_regclass('public.refresh_runs'), to_regclass('public.refresh_steps'))
  ) then
    raise exception 'purge migration aborted: another table has a foreign key to refresh_runs or refresh_steps. Nothing was changed.';
  end if;
  if exists (
    select 1 from pg_trigger t
    where t.tgrelid in (to_regclass('public.refresh_runs'), to_regclass('public.refresh_steps'))
      and not t.tgisinternal and (t.tgtype & 8) <> 0
  ) then
    raise exception 'purge migration aborted: a trigger fires on deletes from refresh_runs or refresh_steps. Nothing was changed.';
  end if;
  -- A step delete sets retry_of to null on other steps (an UPDATE), so the only
  -- update trigger allowed on refresh_steps is the schema's own retry_of check.
  if exists (
    select 1 from pg_trigger t
    where t.tgrelid = to_regclass('public.refresh_steps')
      and not t.tgisinternal and (t.tgtype & 16) <> 0
      and t.tgname <> 'refresh_steps_retry_of_matches_parent'
  ) then
    raise exception 'purge migration aborted: an unexpected trigger fires on updates of refresh_steps. Nothing was changed.';
  end if;
end
$$;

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

-- 4. The paise migration's copy of refresh steps: refresh history only.
drop table if exists public.backup_paise_20261205_refresh_steps;

commit;
