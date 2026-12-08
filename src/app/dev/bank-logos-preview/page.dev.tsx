"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the
 * `dev.tsx` page extension exists only in the development phase), so it is
 * never part of `next build` or a static export. It shows the real daily view
 * and account edit dialog with synthetic accounts, and every logo in the
 * bundled pack, so the logos can be checked in both themes. It makes no
 * network call.
 *
 * Query: ?theme=light|dark (absent: the app's own theme wiring)  &state=day|edit|pack
 *   day  - the daily view's account list (default)
 *   edit - the account edit dialog open on the first account
 *   pack - every bundled logo with its name
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DailyView from '@/components/daily-view';
import { AccountEditDialog } from '@/components/account-edit-dialog';
import { BankLogo } from '@/components/bank-logo';
import { BANK_LOGO_PACK, type BankLogoKey } from '@/lib/bank-logos';
import type { Account, DailyRecord } from '@/lib/types';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';

const account = (n: number, bankName: string, balance: number): Account => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  holderName: `User${n}`,
  bankName,
  accountNumber: `XXXX${String(n).repeat(4)}`,
  balance,
  fds: n === 1 ? [{ id: 'fd1', principal: 100000, maturityDate: '2027-06-01' }] : [],
});

const RECORD: DailyRecord = {
  date: '2026-12-05',
  accounts: [
    account(1, 'PNB', 123456.78),
    account(2, 'HDFC', 50000),
    account(3, 'SBI', 25000.5),
    account(4, 'ICICI', 12000),
    account(5, 'Axis Bank', 8000),
    account(6, 'Others', 3000),
  ],
};

function BankLogosPreview() {
  const params = useSearchParams();
  const theme = previewTheme(params.get('theme'));
  const state = params.get('state') ?? 'day';
  const [editOpen, setEditOpen] = React.useState(state === 'edit');

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  if (state === 'pack') {
    const keys = (Object.keys(BANK_LOGO_PACK) as BankLogoKey[]).sort();
    return (
      <div className="min-h-screen bg-background p-4 md:p-8 max-w-5xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle>Bundled bank logos ({keys.length})</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {keys.map((k) => (
              <div key={k} className="flex items-center gap-3 rounded-md border p-2" data-testid={`pack-${k}`}>
                <BankLogo bankName={BANK_LOGO_PACK[k].name} />
                <span className="text-sm">{BANK_LOGO_PACK[k].name}</span>
              </div>
            ))}
            <div className="flex items-center gap-3 rounded-md border p-2" data-testid="pack-fallback">
              <BankLogo bankName="Others" />
              <span className="text-sm">Others / unknown bank</span>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background p-4 md:p-8 max-w-4xl mx-auto">
      <Card>
        <CardHeader>
          <CardTitle>5 December 2026</CardTitle>
        </CardHeader>
        <CardContent>
          <DailyView record={RECORD} onEdit={() => setEditOpen(true)} onAccountUpdate={() => ({ ok: true })} />
        </CardContent>
      </Card>
      <AccountEditDialog
        account={RECORD.accounts[0]}
        selectedDate={new Date(2026, 11, 5)}
        open={editOpen}
        onOpenChange={setEditOpen}
        onSave={async () => ({ ok: true })}
        onDelete={async () => ({ ok: true })}
      />
    </div>
  );
}

export default function BankLogosPreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <BankLogosPreview />
    </React.Suspense>
  );
}
