export interface FixedDeposit {
  id: string;
  /** Rupees with paise (10000.5); stored exactly as integer paise. */
  principal: number;
  maturityDate: string; // ISO string format (yyyy-MM-dd)
}

export interface Account {
  id: string;
  holderName: string;
  bankName: string;
  accountNumber: string;
  /** Rupees with paise (1234.56); stored exactly as integer paise. */
  balance: number;
  /** The bank account a refresh linked this row to, if any. */
  bankAccountId?: string | null;
  fds: FixedDeposit[];
}

export interface DailyRecord {
  date: string; // yyyy-MM-dd format
  accounts: Account[];
}
