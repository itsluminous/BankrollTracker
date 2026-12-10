/**
 * PNB's Retail login URL answered with a server redirect to PNB's maintenance page
 * (https://netbanking.netpnb.com/error/MaintenancePage.html), as an anonymous GET of the
 * adapter's LOGIN_URL showed on 2026-12-10 between 05:19 and 05:28 IST. That site is outside
 * the adapter's origins, so the phone refuses the redirect (BankWebViewController's Client). This
 * test runs the engine on each window state a refusal can leave. It does not show which one the
 * phone leaves (that needs the device or an instrumented test); the native method named for each
 * is the one expected to produce it:
 * - stays: the login URL with no document (a refusal before anything committed, as by
 *   shouldOverrideUrlLoading or shouldInterceptRequest);
 * - blank: about:blank (onPageStarted's stopLoading, then about:blank);
 * - committed: the maintenance site itself (if the native guards missed it; the engine's own check).
 * In every case the login must stop before anything is typed or tapped, as kupraki saw ("fails to
 * open login page, forget entering credentials"). A control case serves PNB's real User ID page at
 * the same URL from the same host, so "nothing typed" is the redirect's doing, not an empty rig.
 * No browser and no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pnbAdapter } from '../adapters/pnb';
import { FakeClock } from '../clock';
import { FakeHost, fixedSecrets } from '../testing/fake-host';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { PNB_FIXTURES, pnbLogin } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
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
    // Read only in the control case, where the User ID is typed; recognisable if it ever leaks.
    secrets: fixedSecrets({ 'pnb-1': { username: 'USER-SENTINEL', password: 'PASS-SENTINEL' } }),
    clock,
  });
}

const rig = (landing: Landing, loginMode: LoginMode = 'auto') =>
  adapterRig({ adapter: pnbAdapter, host: (c) => host(c, landing), logins: [pnbLogin('pnb-1', { loginMode })] });

const navigations = (h: FakeHost) => h.log.filter((a) => a.op === 'navigate').map((a) => (a as { url: string }).url);
const SKIPPED = ['balance:1234=skipped(login_failed)', 'fds:1234=skipped(login_failed)', 'balance:5678=skipped(login_failed)'];

describe('PNB login URL redirected to the maintenance page', () => {
  it('the maintenance site is outside the PNB adapter scope', () => {
    expect(pnbAdapter.origins).not.toContain(new URL(MAINTENANCE).origin);
  });

  it('control: the same host serving the real User ID page at the login URL does type the User ID', async () => {
    const r = rig('served');
    await r.run();
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)[0]).toBe(USER_ID);
  });

  it.each([
    ['stays: the window keeps the login URL with no page', 'stays', 'layout_changed'],
    ['blank: the window shows about:blank', 'blank', 'unexpected_origin'],
    ['committed: the window shows the maintenance site', 'committed', 'unexpected_origin'],
  ] as const)('%s (%s): the login stops as %s', async (_name, landing, code) => {
    const r = rig(landing);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([`login=failed(${code})`, ...SKIPPED]);
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(r.prompter.requests).toEqual([]);
    expect(r.sink.saves).toEqual([]);
  });

  it.each(['stays', 'blank', 'committed'] as const)('autofill mode (%s) stops the same way before filling anything', async (landing) => {
    const r = rig(landing, 'autofill');
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toMatch(/^login=failed\(/);
    expect(navigations(r.host)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)).toEqual([]);
  });
});
