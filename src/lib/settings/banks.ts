import type { Bank } from '@/lib/db/bank-refresh-types';

/** Banks the refresh can log in to, matching the bank_logins check constraint. */
export const SUPPORTED_BANKS: readonly Bank[] = ['HDFC', 'PNB'];
