/**
 * E2 (hdfc-adapter task): an adapter may log out after its login's reads.
 * Best effort: at most two clicks, never after a security prompt or a failed
 * login, nothing clicked under a blocker, and a logout that goes wrong never
 * fails a read or changes the run's outcome.
 */
import type { BankAdapter } from '../adapter';
import { adapterRig } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { STUB, STUB_SEL, stubAdapter, stubHost, stubLogin, stubPerson, type StubScenario } from '../testing/stub-bank';

blockNetwork();

function logoutRig(sc: StubScenario = {}, o: { hook?: boolean; adapter?: (a: BankAdapter) => BankAdapter; leaveWaitPage?: boolean } = {}) {
  const counter = { calls: 0 };
  const base = stubAdapter(o.hook === false ? {} : { logout: counter });
  const adapter = o.adapter ? o.adapter(base) : base;
  const r = adapterRig({ adapter, host: (c) => stubHost(c, sc), logins: [stubLogin('user_types')] });
  stubPerson(r.clock, r.host, { typesCredentials: true, leaveWaitPage: o.leaveWaitPage });
  return { r, counter };
}

const DONE = ['login=done', 'balance:1234=done'];

describe('E2: logout after the reads', () => {
  it('clicks Logout, then the confirmation, after the last read is saved', async () => {
    const { r } = logoutRig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(DONE);
    expect(summary.status).toBe('done');
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout, STUB_SEL.logoutYes]);
    expect(r.host.currentUrl).toBe(`${STUB}/app/bye`);
    // The save came before the first logout click.
    const saveAt = r.events.findIndex((e) => e.type === 'account_saved');
    const logoutAt = r.events.findIndex((e) => e.type === 'action' && e.description === 'Click "Logout"');
    expect(saveAt).toBeGreaterThanOrEqual(0);
    expect(logoutAt).toBeGreaterThan(saveAt);
  });

  it('makes at most two logout clicks, even when the adapter keeps asking', async () => {
    // Logout reloads a page that shows Logout again; the adapter would click it forever.
    const { r } = logoutRig({ logoutTo: '/app/home' }, {
      adapter: (a) => ({ ...a, logout: () => ({ type: 'click', selector: STUB_SEL.logout, label: 'Logout' }) }) as BankAdapter,
    });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout, STUB_SEL.logout]);
  });

  it('an adapter without the hook makes no extra click', async () => {
    const { r } = logoutRig({}, { hook: false });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts]);
  });

  it('is not tried after a failed login', async () => {
    const { r, counter } = logoutRig({ afterLogin: '/wait' }, { leaveWaitPage: false });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_timeout)', 'balance:1234=skipped(login_failed)']);
    expect(counter.calls).toBe(0);
    expect(r.host.clicks()).toEqual([]);
  });

  it('is not tried after a security prompt during a read', async () => {
    const { r, counter } = logoutRig({ accountsTo: '/app/reset' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=failed(security_prompt)']);
    expect(counter.calls).toBe(0);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts]);
  });

  it('stops at a security prompt that appears after Logout: nothing on it is clicked, the login is capped, the reads stay done', async () => {
    const { r } = logoutRig({ logoutTo: '/app/reset' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(DONE);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout]);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', to: 'user_types' }));
    expect((await r.store.getLoginPolicy('stub-1'))?.modeCap).toBe('user_types');
  });

  it('a page still loading after Logout is never read and ends the logout at once (PNB kept v0.1.7 waiting minutes)', async () => {
    const { r } = logoutRig({ logoutTo: '/app/bye', logoutLoadMs: 30 * 60_000 });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(DONE);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout]);
    const logoutAt = r.host.log.findIndex((a) => a.op === 'click' && a.selector === STUB_SEL.logout);
    expect(r.host.log.slice(logoutAt).some((a) => a.op === 'snapshot')).toBe(false);
  });

  it('a new bank tab Logout opens is read even while the old tab keeps loading (idle is asked of the tab that is read)', async () => {
    const { r } = logoutRig({ logoutTo: '/app/confirm', logoutLoadMs: 30 * 60_000 });
    const click = r.host.click.bind(r.host);
    r.host.click = async (selector, guard, signal) => {
      await click(selector, guard, signal);
      if (selector === STUB_SEL.logout) r.host.pageOpensWindow(`${STUB}/app/confirm`);
    };
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(DONE);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout, STUB_SEL.logoutYes]);
  });

  it('still sees a security prompt the window is sent to while that page is loading (by its URL, unread)', async () => {
    const { r } = logoutRig({ logoutTo: '/app/reset', logoutLoadMs: 30 * 60_000 }, {
      // The fake shows the old URL while loading; the bank's URL for the prompt is what native would report.
      adapter: (a) => {
        let clicked = false;
        return {
          ...a,
          logout: (p, c) => {
            const act = a.logout?.(p, c) ?? null;
            if (act) clicked = true;
            return act;
          },
          urlState: (u) => (clicked ? 'security_prompt' : a.urlState(u)),
        } as BankAdapter;
      },
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(DONE);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout]);
    expect((await r.store.getLoginPolicy('stub-1'))?.modeCap).toBe('user_types');
  });

  it('clicks nothing while a blocker shows; the run is still done', async () => {
    const { r } = logoutRig({ logoutTo: '/app/confirm-blocked' });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts, STUB_SEL.logout]);
    expect(r.host.log.some((a) => a.op === 'refused' && a.selector === STUB_SEL.logoutYes)).toBe(true);
  });

  it('a logout hook that throws, or names a missing button, changes nothing about the run', async () => {
    for (const logout of [
      () => {
        throw new Error('boom');
      },
      () => ({ type: 'click' as const, selector: '#no-such-button', label: 'Logout' }),
      () => ({ type: 'navigate' as const, url: `${STUB}/app/bye`, label: 'Logout' }),
    ]) {
      const { r } = logoutRig({}, { adapter: (a) => ({ ...a, logout }) as BankAdapter });
      const summary = await r.run();
      expect(stepCodes(summary)).toEqual(DONE);
      expect(summary.status).toBe('done');
      expect(r.host.clicks()).toEqual([STUB_SEL.accounts]);
      expect(r.host.log.some((a) => a.op === 'navigate' && a.url === `${STUB}/app/bye`)).toBe(false);
    }
  });
});
