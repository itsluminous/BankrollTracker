"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the
 * `dev.tsx` page extension exists only in the development phase), so it is
 * never part of `next build` or a static export. It renders the real data
 * entry form and saves through the real manual-save code against an
 * in-memory stand-in for the database, with synthetic accounts. It makes no
 * network call.
 *
 * Query: ?theme=light|dark (absent: the app's own theme wiring)  &state=entry|refused
 *   entry   - the save goes through; the stored rows below show the paise.
 *   refused - the next save is refused as the live function refuses an
 *             ambiguous match.
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DataEntryForm from '@/components/data-entry-form';
import { FakeDayStore } from '@/hooks/testing/fake-day-store';
import { DAY_COLUMNS, persistManualDay, toAccount } from '@/lib/manual-save';
import { formatPaise } from '@/lib/money';
import type { DailyRecord } from '@/lib/types';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';

const PREVIEW_USER = '00000000-0000-4000-8000-00000000d3a1';
const DAY = '2026-12-05';
const LINK = '00000000-0000-4000-8000-0000000000b1';

function seed(): FakeDayStore {
  const db = new FakeDayStore(PREVIEW_USER);
  db.delayMs = 150;
  db.seedAccount(DAY, {
    holder_name: 'User1', bank_name: 'PNB', account_number: 'XXXX1111',
    balance_paise: 123456, bank_account_id: LINK, source: 'refresh', refreshed_at: '2026-12-05T04:00:00.000Z',
    fds: [{ principal_paise: 1000050, maturity_date: '2027-06-01' }],
  });
  db.seedAccount(DAY, { holder_name: 'User2', bank_name: 'SBI', account_number: 'XXXX2222', balance_paise: 5000000 });
  return db;
}

async function load(db: FakeDayStore): Promise<Record<string, DailyRecord>> {
  const { data } = await db.client.from('daily_records').select(DAY_COLUMNS).eq('user_id', PREVIEW_USER);
  const out: Record<string, DailyRecord> = {};
  for (const rec of (data ?? []) as any[]) out[rec.record_date] = { date: rec.record_date, accounts: rec.accounts.map(toAccount) };
  return out;
}

function StoredRows({ db, version }: { db: FakeDayStore; version: number }) {
  const rows = db.accountsOn(DAY);
  return (
    <Card data-version={version}>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Stored rows (in-memory preview database)</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm font-mono">
          <thead className="text-muted-foreground text-left">
            <tr><th className="pr-3">bank</th><th className="pr-3">balance_paise</th><th className="pr-3">rupees</th><th className="pr-3">link</th><th>fds (paise)</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id as string} data-testid={`stored-${r.bank_name}`}>
                <td className="pr-3">{String(r.bank_name)}</td>
                <td className="pr-3">{String(r.balance_paise)}</td>
                <td className="pr-3">{formatPaise(r.balance_paise as number)}</td>
                <td className="pr-3">{r.bank_account_id ? 'linked' : '-'}</td>
                <td>{db.fdsOf(r.id as string).map((f) => String(f.principal_paise)).join(', ') || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function ManualSavePreview() {
  const params = useSearchParams();
  const theme = previewTheme(params.get('theme'));
  const state = params.get('state') === 'refused' ? 'refused' : 'entry';
  const db = React.useMemo(() => seed(), []);
  const [known, setKnown] = React.useState<Record<string, DailyRecord> | null>(null);
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    void load(db).then(setKnown);
  }, [db]);

  if (!known) return null;

  const onSave = async (record: Omit<DailyRecord, 'date'>) => {
    if (state === 'refused') {
      db.failNext('rpc', 'upsert_daily_snapshot', {
        code: '21000',
        message: 'upsert_daily_snapshot: more than one row matches an account for this day; fix them by hand first',
      });
    }
    const { result, changed } = await persistManualDay({
      client: db.client,
      userId: PREVIEW_USER,
      date: DAY,
      accounts: record.accounts,
      previousIds: known[DAY].accounts.map((a) => a.id),
      known,
    });
    if (changed) setKnown(await load(db));
    setVersion((v) => v + 1);
    return result;
  };

  return (
    <div className="min-h-screen bg-background p-4 md:p-8 space-y-6 max-w-4xl mx-auto">
      <Card>
        <CardHeader>
          <CardTitle>5 December 2026</CardTitle>
        </CardHeader>
        <CardContent>
          <DataEntryForm
            initialData={known[DAY]}
            onSave={onSave}
            selectedDate={new Date(2026, 11, 5)}
            onCancel={() => undefined}
            getLatestRecord={async () => null}
          />
        </CardContent>
      </Card>
      <StoredRows db={db} version={version} />
    </div>
  );
}

export default function ManualSavePreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <ManualSavePreview />
    </React.Suspense>
  );
}
