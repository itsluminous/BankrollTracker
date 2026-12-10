/**
 * PNB's Retail login URL answered with a server redirect to PNB's maintenance page
 * (https://netbanking.netpnb.com/error/MaintenancePage.html), as an anonymous GET of the
 * adapter's LOGIN_URL showed on 2026-12-10 between 05:19 and 05:28 IST. That site is outside
 * the adapter's origins, so the phone refuses the redirect (BankWebViewController's Client) and,
 * because the page is one of the adapter's maintenancePages, marks the window: every later read
 * or action there fails BANK_MAINTENANCE and windows() reports it. The login must stop as
 * bank_maintenance ("The bank's internet banking is down for maintenance"), before anything is
 * typed or tapped, in each window state the refusal can leave:
 * - stays: the login URL with no document (refused before anything committed);
 * - blank: about:blank (onPageStarted's stopLoading, then about:blank);
 * - committed: the maintenance site itself (the native guards missed it; the engine's own check).
 * Which state the phone leaves is not shown here. A control case serves PNB's real User ID page at
 * the same URL from the same host, so "nothing typed" is the redirect's doing, not an empty rig.
 * No browser and no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BankAdapter } from '../adapter';
import { pnbAdapter } from '../adapters/pnb';
import { FakeClock } from '../clock';
import { isMaintenancePage } from '../engine';
import { BankMaintenanceError } from '../host';
import { FakeHost, fixedSecrets } from '../testing/fake-host';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { PNB_FIXTURES, pnbHost, pnbLogin, SEL } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';
import { MemoryRefreshStore, type RefreshStore } from '../storage';
import type { LoginMode } from '../types';

blockNetwork();

const MAINTENANCE = 'https://netbanking.netpnb.com/error/MaintenancePage.html';
// The body PNB's server sent with its own "Page Unavailable" reply (156 bytes, 2026-12-10).
const UNAVAILABLE_HTML =
  '<HTML><HEAD><TITLE> Page Unavailable </TITLE> </HEAD>\n<BODY> Page requested by the user is unavailable, please contact system administrator. </BODY></HTML>';
const REAL_USER_ID_PAGE = fs.readFileSync(path.join(PNB_FIXTURES, 'real', 'login-userid.html'), 'utf8');
const USER_ID = '[id="AuthenticationFG.USER_PRINCIPAL"]';

type Landing = 'stays' | 'blank' | 'committed' | 'served';

function host(clock: FakeClock, landing: Landing): FakeHost {
  const login = pnbAdapter.loginUrl;
  return new FakeHost({
    pages: {
      [MAINTENANCE]: { html: UNAVAILABLE_HTML, title: 'Page Unavailable' },
      // Only the control case has a page at the login URL ('stays' keeps the URL with no document).
      ...(landing === 'served' ? { [login]: { html: REAL_USER_ID_PAGE, title: 'PNB' } } : {}),
    },
    redirects: landing === 'blank' ? { [login]: 'about:blank' } : landing === 'committed' ? { [login]: MAINTENANCE } : {},
    // The phone refused the redirect to PNB's maintenance page (a committed one was not refused).
    maintenanceRedirects: landing === 'stays' || landing === 'blank' ? [login] : [],
    // Read only in the control case, where the User ID is typed; recognisable if it ever leaks.
    secrets: fixedSecrets({ 'pnb-1': { username: 'USER-SENTINEL', password: 'PASS-SENTINEL' } }),
    clock,
  });
}

const rig = (landing: Landing, o: { loginMode?: LoginMode; adapter?: BankAdapter; store?: RefreshStore } = {}) =>
  adapterRig({
    adapter: o.adapter ?? pnbAdapter,
    host: (c) => host(c, landing),
    logins: [pnbLogin('pnb-1', { loginMode: o.loginMode ?? 'auto' })],
    store: o.store as MemoryRefreshStore | undefined,
  });

const navigations = (h: FakeHost) => h.log.filter((a) => a.op === 'navigate').map((a) => (a as { url: string }).url);
const SKIPPED = ['balance:1234=skipped(login_failed)', 'fds:1234=skipped(login_failed)', 'balance:5678=skipped(login_failed)'];

describe('PNB login URL redirected to the maintenance page', () => {
  it('the maintenance site is outside the PNB adapter scope, and is PNB\'s declared maintenance page', () => {
    expect(pnbAdapter.origins).not.toContain(new URL(MAINTENANCE).origin);
    expect(pnbAdapter.maintenancePages).toEqual([MAINTENANCE]);
  });

  it('control: the same host serving the real User ID page at the login URL does type the User ID', async () => {
    const r = rig('served');
    await r.run();
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)[0]).toBe(USER_ID);
  });

  it.each([
    ['stays: the window keeps the login URL with no page', 'stays'],
    ['blank: the window shows about:blank', 'blank'],
    ['committed: the window shows the maintenance site', 'committed'],
  ] as const)('%s (%s): the login stops as bank_maintenance', async (_name, landing) => {
    const r = rig(landing);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(bank_maintenance)', ...SKIPPED]);
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(r.prompter.requests).toEqual([]);
    expect(r.sink.saves).toEqual([]);
  });

  it.each(['stays', 'blank', 'committed'] as const)('autofill mode (%s) stops the same way before filling anything', async (landing) => {
    const r = rig(landing, { loginMode: 'autofill' });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(bank_maintenance)');
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)).toEqual([]);
  });

  it('user_types mode stops at once instead of waiting 5 minutes for a login on a page that never came', async () => {
    const r = rig('stays', { loginMode: 'user_types' });
    const start = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(bank_maintenance)');
    expect(r.clock.now() - start).toBeLessThan(60_000);
  });

  it('a bank that declares no maintenance page still stops as unexpected_origin there', async () => {
    const r = rig('committed', { adapter: { ...pnbAdapter, maintenancePages: undefined } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(unexpected_origin)');
    expect(fills(r.host)).toEqual([]);
  });

  it('a maintenance stop is not a password try: a later PNB login is not blocked', async () => {
    const store = new MemoryRefreshStore();
    const first = await rig('stays', { store }).run();
    expect(stepCodes(first)[0]).toBe('login=failed(bank_maintenance)');
    // PNB is back: the same login runs on the same store, and is neither blocked nor counted.
    const again = adapterRig({
      adapter: pnbAdapter,
      host: (c) => pnbHost(c, {}, ['pnb-1']),
      logins: [pnbLogin('pnb-1')],
      store,
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }],
    });
    const summary = await again.run();
    expect(summary.blockedLogins).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=done');
  });

  it("another phone's maintenance stop submitted no password, so it does not block this phone", async () => {
    // Phone A's run and steps are shared; its login policy (attempt ledger) is not.
    const runs = new MemoryRefreshStore();
    const phoneA: RefreshStore = Object.assign(Object.create(runs) as RefreshStore, {
      getLoginPolicy: () => Promise.resolve(null),
      setLoginPolicy: () => Promise.resolve(),
    });
    const onA = await rig('stays', { store: phoneA }).run();
    expect(stepCodes(onA)[0]).toBe('login=failed(bank_maintenance)');
    const phoneB = adapterRig({
      adapter: pnbAdapter,
      host: (c) => pnbHost(c, {}, ['pnb-1']),
      logins: [pnbLogin('pnb-1')],
      store: runs,
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }],
    });
    const onB = await phoneB.run();
    expect(onB.blockedLogins).toEqual([]);
    expect(stepCodes(onB)[0]).toBe('login=done');
  });

  it('a maintenance stop after the password was typed is recorded as layout_changed, which counts as a try', async () => {
    const r = adapterRig({
      adapter: pnbAdapter,
      host: (c) => pnbHost(c, {}, ['pnb-1']),
      logins: [pnbLogin('pnb-1')],
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }],
    });
    r.host.onSnapshot = () => {
      if (fills(r.host).includes(SEL.password)) throw new BankMaintenanceError();
    };
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
  });
});

describe('isMaintenancePage', () => {
  const a = { ...pnbAdapter, maintenancePages: [MAINTENANCE] };
  it('matches on https origin and path, ignoring the query and fragment', () => {
    expect(isMaintenancePage(a, MAINTENANCE)).toBe(true);
    expect(isMaintenancePage(a, `${MAINTENANCE}?from=iretail#top`)).toBe(true);
    // The host is compared in its canonical (lower-case) form, as is the default port.
    expect(isMaintenancePage(a, 'https://NETBANKING.netpnb.com/error/MaintenancePage.html')).toBe(true);
    expect(isMaintenancePage(a, 'https://netbanking.netpnb.com:443/error/MaintenancePage.html')).toBe(true);
  });
  it('does not match another path, host, scheme or a malformed URL', () => {
    expect(isMaintenancePage(a, 'https://netbanking.netpnb.com/error/Other.html')).toBe(false);
    // Only the exact page: a trailing slash is another path.
    expect(isMaintenancePage(a, `${MAINTENANCE}/`)).toBe(false);
    expect(isMaintenancePage(a, 'https://evil.example/error/MaintenancePage.html')).toBe(false);
    expect(isMaintenancePage(a, 'http://netbanking.netpnb.com/error/MaintenancePage.html')).toBe(false);
    expect(isMaintenancePage(a, 'about:blank')).toBe(false);
    expect(isMaintenancePage(a, 'not a url')).toBe(false);
    expect(isMaintenancePage({ ...a, maintenancePages: undefined }, MAINTENANCE)).toBe(false);
  });
});
