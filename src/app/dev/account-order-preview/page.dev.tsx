"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the
 * `dev.tsx` page extension exists only in the development phase), so it is
 * never part of `next build` or a static export. It shows two dates whose
 * accounts were written in a different sequence, read the way the dashboard
 * reads them, from an in-memory stand-in for the database with synthetic
 * accounts. It makes no network call.
 *
 * Query: ?theme=light|dark (absent: the app's own theme wiring)  &order=settings|stored  &view=day|form
 *   order=settings - the accounts in the app's order (Settings logins first).
 *   order=stored   - the accounts in the order the database returned them,
 *                    which is what the dashboard showed before the fix.
 *   view=form      - the entry form for each date instead of the day view.
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DailyView from '@/components/daily-view';
import DataEntryForm from '@/components/data-entry-form';
import { FakeDayStore } from '@/hooks/testing/fake-day-store';
import { loadAccountOrder, sortDayAccounts } from '@/lib/account-order';
import { DAY_COLUMNS, toAccount } from '@/lib/manual-save';
import type { DailyRecord } from '@/lib/types';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';

const PREVIEW_USER = '00000000-0000-4000-8000-00000000d3a2';
const DAYS = ['2026-12-01', '2026-12-02'];
const LOGIN_FIRST = '00000000-0000-4000-8000-0000000000a1';
const LOGIN_SECOND = '00000000-0000-4000-8000-0000000000a2';
const LINK_PNB = '00000000-0000-4000-8000-0000000000b1';
const LINK_HDFC = '00000000-0000-4000-8000-0000000000b2';

const ROWS = {
  pnb: { holder_name: 'User1', bank_name: 'PNB', account_number: 'XXXX1111', balance_paise: 12345600, bank_account_id: LINK_PNB },
  hdfc: { holder_name: 'User1', bank_name: 'HDFC', account_number: 'XXXX2222', balance_paise: 23456700, bank_account_id: LINK_HDFC },
  sbi: { holder_name: 'User2', bank_name: 'SBI', account_number: 'XXXX3333', balance_paise: 5000000 },
  axis: { holder_name: 'User2', bank_name: 'Axis', account_number: 'XXXX4444', balance_paise: 7500000 },
};

function seed(): FakeDayStore {
  const db = new FakeDayStore(PREVIEW_USER);
  // Settings: the PNB login first, the HDFC login second.
  db.tables.bank_logins.push(
    { id: LOGIN_SECOND, user_id: PREVIEW_USER, bank: 'HDFC', holder_name: 'User1', sort_order: 1 },
    { id: LOGIN_FIRST, user_id: PREVIEW_USER, bank: 'PNB', holder_name: 'User1', sort_order: 0 },
  );
  db.tables.bank_accounts.push(
    { id: LINK_HDFC, user_id: PREVIEW_USER, bank_login_id: LOGIN_SECOND, kind: 'savings', account_last4: '2222' },
    { id: LINK_PNB, user_id: PREVIEW_USER, bank_login_id: LOGIN_FIRST, kind: 'savings', account_last4: '1111' },
  );
  // The two dates were written in a different sequence, as a refresh and a
  // hand-typed save would leave them.
  for (const k of ['sbi', 'hdfc', 'pnb', 'axis'] as const) db.seedAccount(DAYS[0], ROWS[k]);
  for (const k of ['pnb', 'axis', 'sbi', 'hdfc'] as const) db.seedAccount(DAYS[1], ROWS[k]);
  return db;
}

async function load(db: FakeDayStore, sorted: boolean): Promise<Record<string, DailyRecord>> {
  const [{ data }, order] = await Promise.all([
    db.client.from('daily_records').select(DAY_COLUMNS).eq('user_id', PREVIEW_USER),
    loadAccountOrder(db.client, PREVIEW_USER),
  ]);
  const out: Record<string, DailyRecord> = {};
  for (const rec of (data ?? []) as any[]) {
    const accounts = rec.accounts.map(toAccount);
    out[rec.record_date] = { date: rec.record_date, accounts: sorted ? sortDayAccounts(accounts, order) : accounts };
  }
  return out;
}

function AccountOrderPreview() {
  const params = useSearchParams();
  const theme = previewTheme(params.get('theme'));
  const sorted = params.get('order') !== 'stored';
  const view = params.get('view') === 'form' ? 'form' : 'day';
  const db = React.useMemo(() => seed(), []);
  const [days, setDays] = React.useState<Record<string, DailyRecord> | null>(null);

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    void load(db, sorted).then(setDays);
  }, [db, sorted]);

  if (!days) return null;

  return (
    <div className="min-h-screen bg-background p-4 md:p-8 max-w-6xl mx-auto">
      <p className="text-sm text-muted-foreground mb-4" data-testid="order-mode">
        {sorted ? 'App order: Settings logins first, then hand-typed accounts' : 'Stored order (before the fix)'}
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        {DAYS.map((d) => (
          <Card key={d}>
            <CardHeader>
              <CardTitle>{d}</CardTitle>
            </CardHeader>
            <CardContent>
              {view === 'form' ? (
                <DataEntryForm
                  initialData={days[d]}
                  onSave={async () => ({ ok: true })}
                  selectedDate={new Date(`${d}T00:00:00`)}
                  onCancel={() => undefined}
                  getLatestRecord={async () => null}
                />
              ) : (
                <DailyView record={days[d]} onEdit={() => undefined} />
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export default function AccountOrderPreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <AccountOrderPreview />
    </React.Suspense>
  );
}
