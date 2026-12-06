/**
 * Reproduction for the v0.1.3 phone report (task pnb-account-summary-fix): both PNB logins log in,
 * then the balance and FD steps fail as layout_changed with 'Click "Account Summary"' as the last
 * action. Synthetic pages and a fake host only; nothing contacts PNB.
 */
import { pnbAdapter } from '../adapters/pnb';
import type { RefreshEvent } from '../events';
import { adapterRig } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { pnbHost, pnbLogin, SEL } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

const actions = (events: RefreshEvent[]) =>
  events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);

function rig() {
  const login = pnbLogin();
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => pnbHost(c, { menuHiddenByStyleOnly: true, otp: false, popup: false }, [login.id]),
    logins: [login],
    answers: [{ value: SENTINEL.captcha }],
  });
}

describe('PNB: Account Summary item in the markup but not drawn until the menu opens', () => {
  it('reproduces the phone symptom: the item is clicked directly, the host refuses it, every read is layout_changed', async () => {
    const r = rig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    const acts = actions(r.events);
    expect(acts[acts.length - 1]).toBe('Click "Account Summary"');
    // Manage Accounts is never tried, and the refused item is never actually clicked.
    expect(r.host.clicks()).not.toContain(SEL.manageAccounts);
    expect(r.host.clicks()).not.toContain(SEL.summaryItem);
  });

  // Expected to fail until the menu's real opening mechanism is known and handled.
  it.failing('desired: opens Manage Accounts before clicking the item', async () => {
    const r = rig();
    await r.run();
    expect(r.host.clicks()).toContain(SEL.manageAccounts);
  });
});
