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

describe('PNB real logged-in pages', () => {
  it('reads the balance and both Term Deposits from their detail pages, then logs out (FDs failed as layout_changed on v0.1.6)', async () => {
    const r = rig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:0000=done', 'fds:0000=done']);
    const save = r.sink.saves.find((s) => s.accountId === 'pnb-1-sav');
    expect(save?.balance).toBe(123456.78);
    // The principal is the row's balance (as PNB.py saved it); the maturity date comes from the detail page.
    expect(save?.fds).toEqual([
      { principal: 200_000, maturityDate: '2026-01-01' },
      { principal: 75_000, maturityDate: '2026-01-01' },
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
    expect(pnbAdapter.fdDetails?.read(page)).toEqual({ maturityDate: '2026-01-01', last4: '0000' });
  });

  it('PNB shows dates as dd/mm/yy on the details page (and dd/mm/yyyy elsewhere)', () => {
    expect(parseDate('18/03/26')).toBe('2026-03-18');
    expect(parseDate('18/03/2026')).toBe('2026-03-18');
    expect(parseDate('31/02/26')).toBe('');
    expect(parseDate('18/03/6')).toBe('');
  });

  it('the logged-out page is left alone', () => {
    const page = parse(real('logged-out'));
    const c = pnbAdapter.classify(page);
    expect(c.view).toBe('unknown');
    expect(pnbAdapter.logout?.(page, c) ?? null).toBeNull();
  });
});
