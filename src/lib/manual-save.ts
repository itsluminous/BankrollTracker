/**
 * Saving a day typed by hand. Every write goes through upsert_daily_snapshot
 * (one transaction, integer paise, rows matched by refresh link and then by
 * bank and number), so a save keeps each row's id and link and never deletes
 * and re-inserts the day. The client is passed in, so tests and the dev
 * preview run this same code against an in-memory database.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { format, parseISO } from 'date-fns';
import { upsertDailySnapshot, validateSnapshotInput } from '@/lib/db/bank-refresh-repo';
import type { SnapshotAccountInput } from '@/lib/db/bank-refresh-types';
import { withDayWriteLock } from '@/lib/day-write-lock';
import { AmountError, paiseToRupees, toPaise } from '@/lib/money';
import type { Account, DailyRecord } from '@/lib/types';

/** Why a manual save did not complete; the UI translates it (saveError.<reason>). */
export type SaveErrorReason =
    | 'signed_out'
    | 'ambiguous_match'
    | 'linked_elsewhere'
    | 'name_taken'
    | 'duplicate_account'
    | 'day_changed'
    | 'invalid_amount'
    | 'invalid_input'
    | 'removal_failed'
    | 'answer_lost'
    | 'reload_failed'
    | 'saved_not_reloaded'
    | 'unknown';

export type SaveResult = { ok: true } | { ok: false; reason: SaveErrorReason; message: string };

// The day with its accounts and FDs. Amounts are read in paise: the rupee
// columns are rounded copies kept for the older app. These are the per-day
// accounts rows, not bank_accounts (the Settings refresh targets);
// bank_account_id links a row to its bank_accounts row. It is set per row: a
// row a refresh saved, or one copied forward from such a row, carries it;
// earlier days' rows from before that stay null, and every row goes null once
// that bank_accounts row is deleted.
export const DAY_COLUMNS = `
    id,
    record_date,
    accounts (
        id,
        holder_name,
        bank_name,
        account_number,
        balance,
        balance_paise,
        bank_account_id,
        fixed_deposits (
            id,
            principal,
            principal_paise,
            maturity_date
        )
    )
`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function amountFrom(paise: unknown, rupees: unknown): number {
    if (paise !== null && paise !== undefined) return paiseToRupees(Number(paise));
    return Number(rupees);
}

export function toAccount(acc: any): Account {
    return {
        id: acc.id,
        holderName: acc.holder_name,
        bankName: acc.bank_name,
        accountNumber: acc.account_number,
        balance: amountFrom(acc.balance_paise, acc.balance),
        bankAccountId: acc.bank_account_id ?? null,
        fds: (acc.fixed_deposits ?? []).map((fd: any) => ({
            id: fd.id,
            principal: amountFrom(fd.principal_paise, fd.principal),
            maturityDate: format(parseISO(fd.maturity_date), 'yyyy-MM-dd'),
        })),
    };
}

function matchKey(bankName: string, accountNumber: string): string {
    return `${bankName.replace(/^ +| +$/g, '').toLowerCase()}|${accountNumber.replace(/^ +| +$/g, '')}`;
}

const MESSAGES: Record<SaveErrorReason, string> = {
    signed_out: 'You are signed out. Sign in and save again.',
    ambiguous_match: 'More than one row on this day matches the same account (bank and number). Remove the extra row, then save again. Nothing was saved.',
    linked_elsewhere: "This day's row for that bank and number belongs to a different linked bank account. Nothing was saved.",
    name_taken: 'Another account on this day already has this bank and account number. Nothing was saved.',
    duplicate_account: 'The same account (bank and number) is listed twice. Remove one and save again. Nothing was saved.',
    day_changed: 'The day changed while saving. Save again.',
    invalid_amount: 'An amount is not valid: use rupees with at most two decimals, not negative. Nothing was saved.',
    invalid_input: 'Some account details are missing or too long. Nothing was saved.',
    removal_failed: 'The balances were saved, but an old row could not be removed, so an account may show twice. Remove the extra row.',
    answer_lost: "The answer to this change did not arrive, so the day was reloaded as it is stored. Check it, then try again if needed.",
    reload_failed: 'This change may have been saved, but the day could not be reloaded. Reload the page before trying again.',
    saved_not_reloaded: 'The change was made, but the day could not be reloaded. Reload the page before making more changes.',
    unknown: 'The day could not be saved. Try again.',
};

/** A failed SaveResult with its default English message (the UI translates the reason). */
export function saveFailure(reason: SaveErrorReason): SaveResult {
    return { ok: false, reason, message: MESSAGES[reason] };
}

/** Maps a refusal from upsert_daily_snapshot (or the client-side check of the same rules) to a reason. */
export function saveErrorReason(error: unknown): SaveErrorReason {
    if (error instanceof AmountError) return 'invalid_amount';
    const e = (error ?? {}) as { code?: string; message?: string };
    const msg = String(e.message ?? '');
    if (/more than one row matches/i.test(msg)) return 'ambiguous_match';
    if (/linked to a different bank account/i.test(msg)) return 'linked_elsewhere';
    if (/already has this bank name and number/i.test(msg)) return 'name_taken';
    if (/appears more than once/i.test(msg)) return 'duplicate_account';
    if (e.code === '40001' || /day changed during the save/i.test(msg)) return 'day_changed';
    if (e.code === '28000' || /not authenticated/i.test(msg)) return 'signed_out';
    if (/balance|principal|paise/i.test(msg) && (e.code === '22023' || !e.code)) return 'invalid_amount';
    if (e.code === '22023' || /holderName|bankName|accountNumber|holder_name|characters|1 to \d+ entries|payload is larger/i.test(msg)) return 'invalid_input';
    return 'unknown';
}


export interface PersistDayInput {
    client: SupabaseClient;
    userId: string | null;
    /** yyyy-MM-dd */
    date: string;
    /** The accounts to save for the day, as the form or dialog holds them. */
    accounts: Account[];
    /** Rows of the day that may be removed if the save does not keep them. */
    previousIds: string[];
    /** What the person last loaded, by day: links and the day's row ids. */
    known: Record<string, DailyRecord>;
}

/**
 * Saves `accounts` for the day through upsert_daily_snapshot, then removes the
 * rows in `previousIds` that the save did not keep: the accounts the person
 * removed, or the old row of an unlinked account renamed into a new one. Only
 * ids that are rows of this day in `known` are removed, so a row a refresh
 * added since the data was loaded is never removed. `changed` says whether
 * anything was written, so the caller knows to reload.
 */
export function persistManualDay(input: PersistDayInput): Promise<{ result: SaveResult; changed: boolean }> {
    // One day write at a time in this app, so a refresh save never lands between this read and write.
    return withDayWriteLock(() => persistManualDayLocked(input));
}

async function persistManualDayLocked(input: PersistDayInput): Promise<{ result: SaveResult; changed: boolean }> {
    const { client, userId, date, accounts, previousIds, known } = input;
    if (!userId) return { result: saveFailure('signed_out'), changed: false };

    const dayRows = known[date]?.accounts ?? [];
    const byId = new Map<string, Account>();
    Object.values(known).forEach((rec) => rec.accounts.forEach((acc) => byId.set(acc.id, acc)));
    let changed = false;
    // Set just before a write is sent: an error after that with no database
    // code (a dropped connection) may follow a commit.
    let sent = false;

    try {
        // An account that is already a row of this day must not be renamed onto
        // another of the day's rows: the save would overwrite that row instead.
        for (const acc of accounts) {
            if (!dayRows.some((row) => row.id === acc.id)) continue;
            const key = matchKey(acc.bankName, acc.accountNumber);
            if (dayRows.some((row) => row.id !== acc.id && matchKey(row.bankName, row.accountNumber) === key)) {
                return { result: saveFailure('name_taken'), changed };
            }
        }

        const kept = new Set<string>();
        const snapshot: SnapshotAccountInput[] = [];
        const prefilled = new Map<SnapshotAccountInput, Account>();
        for (const acc of accounts) {
            const item: SnapshotAccountInput = {
                bankAccountId: byId.get(acc.id)?.bankAccountId ?? acc.bankAccountId ?? null,
                holderName: acc.holderName,
                bankName: acc.bankName,
                accountNumber: acc.accountNumber,
                // Balances may be negative (overdrawn), as the database allows; principals may not.
                balancePaise: toPaise(acc.balance, { allowNegative: true }),
                fds: (acc.fds ?? []).map((fd) => ({ principalPaise: toPaise(fd.principal), maturityDate: fd.maturityDate })),
            };
            // An account the person left as loaded is not sent: the save would only
            // re-stamp it, and could overwrite a newer value a refresh wrote since.
            const loaded = dayRows.find((row) => row.id === acc.id);
            if (loaded && sameAccount(loaded, item)) {
                kept.add(acc.id);
                continue;
            }
            // A negative balance is kept only where this account already stored it
            // (an overdraft a refresh read, on this day or the day it was filled
            // from); a negative amount the person types is refused.
            const stored = byId.get(acc.id);
            if (item.balancePaise < 0 && !(stored && toPaise(stored.balance, { allowNegative: true }) === item.balancePaise)) {
                throw new AmountError('negative', 'The amount cannot be negative');
            }
            snapshot.push(item);
            // Filled from another day (the entry form's prefill): what the person left as filled
            // must not overwrite what a refresh stored on this day since the data was loaded.
            if (!loaded && stored) prefilled.set(item, stored);
        }

        if (prefilled.size > 0) {
            const newer = await rowsAddedSinceLoad(client, userId, date, dayRows);
            for (const [item, from] of prefilled) {
                // The refresh's row for this account: by its link, else by the bank and number the
                // prefill had (the person may have renamed it in the form) or now has.
                const keys = new Set([matchKey(from.bankName, from.accountNumber), matchKey(item.bankName, item.accountNumber)]);
                const row = newer.find((r) =>
                    item.bankAccountId ? r.bank_account_id === item.bankAccountId : keys.has(matchKey(r.bank_name, r.account_number)));
                if (!row) continue;
                if (sameAccount(from, item)) {
                    snapshot.splice(snapshot.indexOf(item), 1);
                    continue;
                }
                // Write onto the refresh's row (by its link), so a rename updates it rather than adding a second.
                if (!item.bankAccountId && row.bank_account_id) item.bankAccountId = row.bank_account_id;
                // Changed in part: keep the refreshed balance and FDs the person did not change.
                if (sameBalance(from, item)) {
                    item.balancePaise = row.balance_paise != null ? Number(row.balance_paise) : toPaise(Number(row.balance), { allowNegative: true });
                }
                if (sameFds(from, item)) delete item.fds;
            }
        }

        if (snapshot.length > 0) {
            // Refuse bad input here, before `sent`, so it is never taken for a lost answer.
            validateSnapshotInput(date, snapshot);
            sent = true;
            const saved = await upsertDailySnapshot(client, date, snapshot);
            changed = true;
            saved.accounts.forEach((a) => kept.add(a.accountId));
        }

        const remove = previousIds.filter((id) => UUID_RE.test(id) && !kept.has(id) && dayRows.some((row) => row.id === id));
        if (remove.length > 0) {
            // One request, scoped to the caller's rows; a row's FDs go with it.
            const { error } = await client.from('accounts').delete().eq('user_id', userId).in('id', remove);
            changed = true;
            if (error) {
                console.error('Error removing accounts:', error);
                // Without a database code the delete may have landed; the caller reloads either way.
                const deleteCode = (error as { code?: unknown }).code;
                const deleteAnswered = typeof deleteCode === 'string' && deleteCode !== '';
                return { result: saveFailure(deleteAnswered ? 'removal_failed' : 'answer_lost'), changed };
            }
        }
        return { result: { ok: true }, changed };
    } catch (error) {
        console.error('Error saving data:', error);
        // A refusal from the database carries its code and changed nothing (one
        // transaction), so the form keeps what was typed. Without an answer the
        // write may have landed: reload, so the next save starts from what is
        // stored rather than from rows that may no longer match it.
        const reason = saveErrorReason(error);
        const code = (error as { code?: unknown } | null)?.code;
        const answered = typeof code === 'string' && code !== '';
        if (sent && !answered && reason === 'unknown') {
            return { result: saveFailure('answer_lost'), changed: true };
        }
        return { result: saveFailure(reason), changed };
    }
}

/** The day's stored rows that were not in what the person loaded (a refresh wrote them since). */
async function rowsAddedSinceLoad(client: SupabaseClient, userId: string, date: string, dayRows: Account[]): Promise<any[]> {
    const { data, error } = await client
        .from('daily_records')
        .select(DAY_COLUMNS)
        .eq('user_id', userId)
        .eq('record_date', date)
        .maybeSingle();
    if (error) throw error;
    const seen = new Set(dayRows.map((r) => r.id));
    return (((data as any)?.accounts ?? []) as any[]).filter((r) => !seen.has(r.id));
}

function sameBalance(loaded: Account, item: SnapshotAccountInput): boolean {
    try {
        return toPaise(loaded.balance, { allowNegative: true }) === item.balancePaise;
    } catch {
        return false;
    }
}

function sameFds(loaded: Account, item: SnapshotAccountInput): boolean {
    const fds = item.fds ?? [];
    if (loaded.fds.length !== fds.length) return false;
    return loaded.fds.every((fd, i) => {
        try {
            return toPaise(fd.principal) === fds[i].principalPaise && fd.maturityDate === fds[i].maturityDate;
        } catch {
            return false;
        }
    });
}

function sameAccount(loaded: Account, item: SnapshotAccountInput): boolean {
    if (loaded.holderName !== item.holderName || loaded.bankName !== item.bankName || loaded.accountNumber !== item.accountNumber) {
        return false;
    }
    let loadedPaise: number;
    try {
        loadedPaise = toPaise(loaded.balance, { allowNegative: true });
    } catch {
        return false;
    }
    if (loadedPaise !== item.balancePaise) return false;
    const fds = item.fds ?? [];
    if (loaded.fds.length !== fds.length) return false;
    return loaded.fds.every((fd, i) => {
        try {
            return toPaise(fd.principal) === fds[i].principalPaise && fd.maturityDate === fds[i].maturityDate;
        } catch {
            return false;
        }
    });
}
