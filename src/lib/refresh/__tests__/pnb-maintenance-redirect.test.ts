/**
 * PNB's Retail login URL answered with a server redirect to PNB's maintenance page
 * (https://netbanking.netpnb.com/error/MaintenancePage.html), as an anonymous GET of the
 * adapter's LOGIN_URL showed on 2026-12-10 between 05:19 and 05:25 IST. That site is outside
 * the adapter's origins, so the phone refuses the redirect (BankWebViewController: the window
 * stays on about:blank) or, if anything committed, the engine reads a page on another site.
 * Either way the login must stop before anything is typed, as kupraki saw ("fails to open
 * login page, forget entering credentials"). No browser and no network.
 */
import { pnbAdapter } from '../adapters/pnb';
import { FakeClock } from '../clock';
import { FakeHost, fixedSecrets } from '../testing/fake-host';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { pnbLogin } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import type { LoginMode } from '../types';

blockNetwork();

const MAINTENANCE = 'https://netbanking.netpnb.com/error/MaintenancePage.html';
// The body PNB's server sent with its own "Page Unavailable" reply (156 bytes, 2026-12-10).
const UNAVAILABLE_HTML =
  '<HTML><HEAD><TITLE> Page Unavailable </TITLE> </HEAD>\n<BODY> Page requested by the user is unavailable, please contact system administrator. </BODY></HTML>';

function maintenanceHost(clock: FakeClock, landsOn: 'about:blank' | typeof MAINTENANCE): FakeHost {
  return new FakeHost({
    pages: { [MAINTENANCE]: { html: UNAVAILABLE_HTML, title: 'Page Unavailable' } },
    redirects: { [pnbAdapter.loginUrl]: landsOn },
    secrets: fixedSecrets({ 'pnb-1': { username: 'USER-SENTINEL', password: 'PASS-SENTINEL' } }),
    clock,
  });
}

const rig = (landsOn: 'about:blank' | typeof MAINTENANCE, loginMode: LoginMode = 'auto') =>
  adapterRig({ adapter: pnbAdapter, host: (c) => maintenanceHost(c, landsOn), logins: [pnbLogin('pnb-1', { loginMode })] });

describe('PNB login URL redirected to the maintenance page', () => {
  it('the maintenance site is outside the PNB adapter scope', () => {
    expect(pnbAdapter.origins).not.toContain(new URL(MAINTENANCE).origin);
  });

  it.each([
    ['refused redirect: the bank window stays blank (what the phone does)', 'about:blank'],
    ['committed redirect: the window shows the maintenance site', MAINTENANCE],
  ] as const)('%s: the login stops as unexpected_origin and nothing is typed or tapped', async (_name, landsOn) => {
    const r = rig(landsOn);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(unexpected_origin)',
      'balance:1234=skipped(login_failed)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
    ]);
    expect(r.host.log.filter((a) => a.op === 'navigate').map((a) => (a as { url: string }).url)).toEqual([pnbAdapter.loginUrl]);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(r.prompter.requests).toEqual([]);
    expect(r.sink.saves).toEqual([]);
  });

  it('autofill mode stops the same way before filling anything', async () => {
    const r = rig('about:blank', 'autofill');
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(unexpected_origin)');
    expect(fills(r.host)).toEqual([]);
  });
});
