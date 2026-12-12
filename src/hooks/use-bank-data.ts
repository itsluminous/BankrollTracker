"use client";

import { useState, useEffect, useCallback, useRef } from 'react';
import type { DailyRecord, Account } from '@/lib/types';
import { format, parseISO, isValid } from 'date-fns';
import { supabase, checkSupabaseConnection } from '@/lib/supabase';
import { DAY_COLUMNS, persistManualDay, saveFailure, toAccount, type SaveResult } from '@/lib/manual-save';
import { loadAccountOrder, sortDayAccounts } from '@/lib/account-order';
import { useAuth } from './use-auth';

export type { SaveErrorReason, SaveResult } from '@/lib/manual-save';

/**
 * The dashboard's days. Reads and writes the per-day accounts rows (with
 * daily_records and fixed_deposits); bank_accounts, the Settings refresh
 * targets, is only read for the display order. See DB_Setup.sql.
 */
export function useBankData() {
    const { user, loading: authLoading } = useAuth();
    const [data, setData] = useState<Record<string, DailyRecord>>({});
    const [loading, setLoading] = useState(true);
    const [dbUnavailable, setDbUnavailable] = useState(false);
    const [hasFetchedInitialData, setHasFetchedInitialData] = useState(false);

    // `quiet` reloads after a save without the loading state, so an open form
    // or dialog is not swapped for skeletons while it waits for the result; a
    // quiet reload that fails keeps the data already shown and returns false.
    const fetchDailyRecords = useCallback(async (options: { quiet?: boolean } = {}): Promise<boolean> => {
        if (!user) {
            setData({});
            setLoading(false);
            return true;
        }

        if (!options.quiet) setLoading(true);
        try {
            // The day's accounts come back in no defined order; the Settings
            // order is read with them so every date lists them the same way.
            const [{ data: records, error }, accountOrder] = await Promise.all([
                supabase
                    .from('daily_records')
                    .select(DAY_COLUMNS)
                    .eq('user_id', user.id)
                    .order('record_date', { ascending: false }),
                loadAccountOrder(supabase, user.id),
            ]);

            if (error) {
                throw error;
            }

            const formattedData: Record<string, DailyRecord> = {};
            records?.forEach((record: any) => {
                const dateStr = format(parseISO(record.record_date), 'yyyy-MM-dd');
                formattedData[dateStr] = {
                    date: dateStr,
                    accounts: sortDayAccounts((record.accounts ?? []).map(toAccount), accountOrder),
                };
            });
            setData(formattedData);
            return true;
        } catch (error) {
            console.error("Error fetching daily records:", error);
            if (options.quiet) return false;
            // Distinguish "no data" from "database unreachable" (e.g., a paused
            // free-tier Supabase project) so the UI can show a helpful note.
            const reachable = await checkSupabaseConnection();
            if (!reachable) {
                setDbUnavailable(true);
            }
            setData({});
            return false;
        } finally {
            setLoading(false);
        }
    }, [user]);

    useEffect(() => {
        if (!authLoading && !hasFetchedInitialData) {
            fetchDailyRecords();
            setHasFetchedInitialData(true);
        }
    }, [user, authLoading, fetchDailyRecords, hasFetchedInitialData]);

    // The data the person last saw, for the save below (links and the day's row ids).
    const dataRef = useRef(data);
    dataRef.current = data;

    /**
     * Saves `accounts` for the day through upsert_daily_snapshot (one
     * transaction, amounts in paise; each row is matched by its refresh link,
     * then by bank and number, so its id and link are kept and the day's other
     * rows are untouched). Then removes the rows in `previousIds` that the save
     * did not keep: the accounts the person removed, or the old row of an
     * account renamed into a new one. Rows a refresh added since the data was
     * loaded are never in `previousIds`, so they are never removed.
     */
    const persistDay = useCallback(async (dateStr: string, accounts: Account[], previousIds: string[]): Promise<SaveResult> => {
        const { result, changed } = await persistManualDay({
            client: supabase,
            userId: user?.id ?? null,
            date: dateStr,
            accounts,
            previousIds,
            known: dataRef.current,
        });
        // A refused save changed nothing (one transaction), so the form keeps
        // what the person typed; after any write, show what is stored now. If
        // that reload fails, the shown data may no longer match what is stored.
        if (changed && !(await fetchDailyRecords({ quiet: true }))) {
            // Keep a known outcome; only an unknown one becomes "could not reload".
            if (result.ok) return saveFailure('saved_not_reloaded');
            if (result.reason === 'answer_lost') return saveFailure('reload_failed');
        }
        return result;
    }, [user, fetchDailyRecords]);

    /** Saves the whole day as the entry form shows it; accounts missing from it are removed. */
    const saveData = useCallback(async (date: Date, newRecord: Omit<DailyRecord, 'date'>): Promise<SaveResult> => {
        const dateStr = format(date, 'yyyy-MM-dd');
        const previousIds = (dataRef.current[dateStr]?.accounts ?? []).map((acc) => acc.id);
        return persistDay(dateStr, newRecord.accounts, previousIds);
    }, [persistDay]);

    /** Saves one account of the day (the edit dialog); the day's other accounts are not sent. */
    const saveAccount = useCallback(async (date: Date, account: Account): Promise<SaveResult> => {
        return persistDay(format(date, 'yyyy-MM-dd'), [account], [account.id]);
    }, [persistDay]);

    /** Removes one account (and its FDs) from the day. */
    const deleteAccount = useCallback(async (date: Date, accountId: string): Promise<SaveResult> => {
        return persistDay(format(date, 'yyyy-MM-dd'), [], [accountId]);
    }, [persistDay]);

    const getLatestRecord = useCallback(async (beforeDate: Date | undefined) => {
        if (!user || !beforeDate || !isValid(beforeDate)) return null;

        const dateStr = format(beforeDate, 'yyyy-MM-dd');

        try {
            const [{ data: record, error }, accountOrder] = await Promise.all([
                supabase
                    .from('daily_records')
                    .select(DAY_COLUMNS)
                    .eq('user_id', user.id)
                    .lt('record_date', dateStr) // Get records before the specified date
                    .order('record_date', { ascending: false })
                    .limit(1)
                    .single(),
                loadAccountOrder(supabase, user.id),
            ]);

            if (error && error.code !== 'PGRST116') { // PGRST116 means no rows found
                throw error;
            }

            if (!record) return null;

            return {
                date: format(parseISO(record.record_date), 'yyyy-MM-dd'),
                accounts: sortDayAccounts(((record as any).accounts ?? []).map(toAccount), accountOrder),
            };

        } catch (error) {
            console.error("Error fetching latest record:", error);
            return null;
        }
    }, [user]);

    const getLatestDateWithData = useCallback(() => {
        const dateStrings = Object.keys(data);
        if (dateStrings.length === 0) {
            return null;
        }
        dateStrings.sort((a, b) => b.localeCompare(a));
        return parseISO(dateStrings[0]);
    }, [data]);

    const importData = useCallback(async (newData: Record<string, DailyRecord>) => {
        if (!user) {
            console.error("User not authenticated. Cannot import data.");
            return false;
        }

        try {
            // Delete all existing data for the user first
            await supabase.from('fixed_deposits').delete().eq('user_id', user.id);
            await supabase.from('accounts').delete().eq('user_id', user.id);
            await supabase.from('daily_records').delete().eq('user_id', user.id);

            for (const dateStr in newData) {
                const record = newData[dateStr];
                const { data: insertedRecord, error: insertRecordError } = await supabase
                    .from('daily_records')
                    .insert({ user_id: user.id, record_date: record.date })
                    .select('id')
                    .single();

                if (insertRecordError) throw insertRecordError;
                const dailyRecordId = insertedRecord.id;

                for (const account of record.accounts) {
                    const { data: insertedAccount, error: insertAccountError } = await supabase
                        .from('accounts')
                        .insert({
                            daily_record_id: dailyRecordId,
                            user_id: user.id,
                            holder_name: account.holderName,
                            bank_name: account.bankName,
                            account_number: account.accountNumber,
                            balance: account.balance,
                        })
                        .select('id')
                        .single();

                    if (insertAccountError) throw insertAccountError;

                    if (account.fds && account.fds.length > 0) {
                        const fdsToInsert = account.fds.map(fd => ({
                            account_id: insertedAccount.id,
                            user_id: user.id,
                            principal: fd.principal,
                            maturity_date: fd.maturityDate,
                        }));
                        const { error: insertFdsError } = await supabase
                            .from('fixed_deposits')
                            .insert(fdsToInsert);

                        if (insertFdsError) throw insertFdsError;
                    }
                }
            }
            await fetchDailyRecords();
            return true;
        } catch (error) {
            console.error("Failed to import data:", error);
            return false;
        }
    }, [user, fetchDailyRecords]);

    // A refresh saves its accounts one by one: reload quietly after each, one
    // reload at a time, and once more if a save landed while one was running.
    // Every call resolves once a pass that started after it has finished, so
    // a caller that awaits it sees what is stored now; it resolves to whether
    // that last pass read the records (a quiet failure keeps the shown data).
    const reloadState = useRef<{ running: Promise<boolean> | null; again: boolean }>({ running: null, again: false });
    const reload = useCallback((): Promise<boolean> => {
        const r = reloadState.current;
        if (r.running) {
            r.again = true;
            return r.running;
        }
        const run = (async () => {
            let ok = false;
            try {
                do {
                    r.again = false;
                    ok = await fetchDailyRecords({ quiet: true });
                } while (r.again);
                return ok;
            } finally {
                r.running = null;
            }
        })();
        r.running = run;
        return run;
    }, [fetchDailyRecords]);

    return { data, loading: loading || authLoading, dbUnavailable, getLatestRecord, saveData, saveAccount, deleteAccount, importData, getLatestDateWithData, reload };
}
