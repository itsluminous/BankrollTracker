/**
 * PNB on its REAL logged-in pages (__fixtures__/pnb/real/logged-in-*.html: the dashboard, Account
 * Summary, a Term Deposit's details and the logged-out page, saved 2026-12-07 from kupraki's own
 * login and scrubbed: every name, number, amount, date and token replaced). v0.1.6 read the balance
 * here but every PNB FD step failed as layout_changed. Nothing contacts PNB.
 */
import { parseDate, pnbAdapter } from '../adapters/pnb';
import { adapterRig } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { PNB_FIXTURES, PNB_LOGGED_OUT, PNB_SUMMARY_LINK_REAL, pnbHost, pnbLogin, SEL } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';
import * as fs from 'fs';
import * as path from 'path';

blockNetwork();

const real = (f: string) => fs.readFileSync(path.join(PNB_FIXTURES, 'real', `logged-in-${f}.html`), 'utf8');
const parse = (html: string, url = 'https://iretail.pnb.bank.in/corp/Finacle?bwayparam=TOKEN') => ({ url, title: 'PNB', doc: new DOMParser().parseFromString(html, 'text/html') });

function rig() {
  const login = pnbLogin('pnb-1', { accounts: [{ id: 'pnb-1-sav', kind: 'savings', last4: '0000', hasFds: true }] });
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => pnbHost(c, { realLoggedIn: true, otp: false, popup: false }, [login.id]),
    logins: [login],
    answers: [{ value: SENTINEL.captcha }],
  });
}

/**
 * The scrubbed pages give every date 01/01/26 and every number zeros, so they cannot show which
 * field or row was read. This test-local copy gives each a value of its own (the fixtures are
 * untouched): operative rows ending 1234 and 5678, deposits ending 1111 (row 2) and 2222 (row 3),
 * and on each details page a distinct open, start and maturity date and a Deposit Amount that
 * differs from the row's balance.
 */
const num = (tail: string, dp = false) => (dp ? '0'.repeat(6) + 'DP' + '0'.repeat(4) : '0'.repeat(12)) + tail;
interface DetailValues { id: string; open: string; start: string; maturity: string; amount: string }
const DETAIL: Record<string, DetailValues> = {
  '2': { id: num('1111', true), open: '01/02/25', start: '18/03/26', maturity: '18/03/27', amount: 'INR 1,50,000.00' },
  '3': { id: num('2222', true), open: '01/02/25', start: '19/04/27', maturity: '19/04/28', amount: 'INR 60,000.00' },
};

function distinct(overrides: Record<string, Partial<DetailValues>> = {}) {
  return (page: string, html: string): string => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const set = (sel: string, v: string) => {
      const el = doc.querySelector(sel);
      if (!el) throw new Error(`fixture has no ${sel}`);
      el.textContent = v;
    };
    if (page === 'account-summary') {
      set('tr[id="0"] .menuPullDownHead', num('1234'));
      set('tr[id="1"] .menuPullDownHead', num('5678'));
      set('[id="HREF_AccountSummaryFG.ACCOUNT_DISPLAY_NAME_ARRAY[2]"]', num('1111', true));
      set('[id="HREF_AccountSummaryFG.ACCOUNT_DISPLAY_NAME_ARRAY[3]"]', num('2222', true));
    }
    const row = /^term-deposit-details:(\d)$/.exec(page)?.[1];
    if (row) {
      const v = { ...DETAIL[row], ...overrides[row] };
      set('#HREF_actIDOutput', v.id);
      set('#HREF_actOpenDateOutput', v.open);
      set('#HREF_depositStartDateOutput', v.start);
      set('#HREF_maturityDateOutput', v.maturity);
      set('#HREF_depositAmountOutput', v.amount);
    }
    return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
  };
}

function distinctRig(overrides: Record<string, Partial<DetailValues>> = {}) {
  const login = pnbLogin('pnb-1', {
    accounts: [
      { id: 'pnb-1-a', kind: 'savings', last4: '1234', hasFds: true },
      { id: 'pnb-1-b', kind: 'savings', last4: '5678', hasFds: false },
    ],
  });
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => pnbHost(c, { realLoggedIn: true, realEdit: distinct(overrides), otp: false, popup: false }, [login.id]),
    logins: [login],
    answers: [{ value: SENTINEL.captcha }],
  });
}

describe('PNB real logged-in pages', () => {
  it('reads the balance and both Term Deposits from their detail pages, then logs out (FDs failed as layout_changed on v0.1.6)', async () => {
    const r = rig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:0000=done', 'fds:0000=done']);
    const save = r.sink.saves.find((s) => s.accountId === 'pnb-1-sav');
    expect(save?.balance).toBe(123456.78);
    // The principal is the details page's Deposit Amount (kupraki, 2026-12-07; the rows show 2,00,000
    // and 75,000), the maturity date the details page's. Scrubbed, both deposits read the same.
    expect(save?.fds).toEqual([
      { principal: 123_456.78, maturityDate: '2026-01-01' },
      { principal: 123_456.78, maturityDate: '2026-01-01' },
    ]);
    // Back after the first deposit only; Logout from the last page the read ended on.
    expect(r.host.clicks()).toEqual([SEL.userIdSubmit, SEL.loginSubmit, SEL.fdLink(2), SEL.back, SEL.fdLink(3), SEL.logout]);
    // The summary link is opened once; nothing after the logged-out page.
    const navs = r.host.log.filter((a) => a.op === 'navigate').map((a) => (a as { url: string }).url);
    expect(navs.filter((u) => u === PNB_SUMMARY_LINK_REAL)).toHaveLength(1);
    expect(r.host.currentUrl).toBe(PNB_LOGGED_OUT);
  });

  it('the Term Deposit details page: its own number and maturity date are read', () => {
    const page = parse(real('term-deposit-details'));
    const c = pnbAdapter.classify(page);
    expect(c.view).toBe('fd_detail');
    expect(pnbAdapter.fdDetails?.read(page)).toEqual({ maturityDate: '2026-01-01', last4: '0000', depositAmount: 123_456.78 });
  });

  it('PNB shows dates as dd/mm/yy on the details page (and dd/mm/yyyy elsewhere)', () => {
    expect(parseDate('18/03/26')).toBe('2026-03-18');
    expect(parseDate('18/03/2026')).toBe('2026-03-18');
    expect(parseDate('31/02/26')).toBe('');
    expect(parseDate('18/03/6')).toBe('');
  });

  it("with distinct values: each row's balance, each deposit's own maturity date and Deposit Amount", async () => {
    const r = distinctRig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(r.sink.saves.find((s) => s.accountId === 'pnb-1-a')?.balance).toBe(123_456.78);
    expect(r.sink.saves.find((s) => s.accountId === 'pnb-1-b')?.balance).toBe(50_000);
    // Maturity, not the start or open date; the Deposit Amount, not the row's 2,00,000 / 75,000.
    expect(r.sink.saves.find((s) => s.accountId === 'pnb-1-a')?.fds).toEqual([
      { principal: 150_000, maturityDate: '2027-03-18' },
      { principal: 60_000, maturityDate: '2028-04-19' },
    ]);
  });

  it("a details page showing another deposit's number fails the FD step, nothing saved from it", async () => {
    const r = distinctRig({ '2': { id: num('2222', true) } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)', 'balance:5678=done']);
    expect(r.sink.saves.find((s) => s.accountId === 'pnb-1-a')?.fds).toBeUndefined();
  });

  it('a details page whose Deposit Amount cannot be read fails the FD step (nothing guessed)', async () => {
    const r = distinctRig({ '3': { amount: '' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)', 'balance:5678=done']);
  });

  it('the logged-out page is left alone', () => {
    const page = parse(real('logged-out'));
    const c = pnbAdapter.classify(page);
    expect(c.view).toBe('unknown');
    expect(pnbAdapter.logout?.(page, c) ?? null).toBeNull();
  });
});
