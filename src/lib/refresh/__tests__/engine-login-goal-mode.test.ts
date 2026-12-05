/**
 * E1 (hdfc-adapter task): the login goal tells the adapter the effective login
 * mode, so a bank can tap its in-between sign-in buttons in autofill only, and
 * in autofill a page with nothing to fill after the credentials went in is
 * left to the person (as user_types does), not taken for a changed layout.
 */
import type { Goal } from '../adapter';
import type { RefreshEvent } from '../events';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { STUB_SEL, stubAdapter, stubHost, stubLogin, stubPerson, type StubScenario } from '../testing/stub-bank';
import type { LoginMode } from '../types';

blockNetwork();

function stubRig(mode: LoginMode, sc: StubScenario = {}, person: Parameters<typeof stubPerson>[2] = { typesCredentials: mode === 'user_types' }) {
  const goals: Goal[] = [];
  const r = adapterRig({ adapter: stubAdapter({ goals }), host: (c) => stubHost(c, sc), logins: [stubLogin(mode)] });
  stubPerson(r.clock, r.host, person);
  return { r, goals };
}

const loginGoals = (goals: Goal[]) => goals.filter((g) => g.kind === 'login');
const used = (events: RefreshEvent[]) => events.find((e): e is Extract<RefreshEvent, { type: 'login_mode' }> => e.type === 'login_mode')?.used;

describe('E1: the login goal carries the login mode', () => {
  it.each<LoginMode>(['user_types', 'autofill', 'auto'])('%s: every login goal names the mode the engine uses', async (mode) => {
    const { r, goals } = stubRig(mode);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(loginGoals(goals).length).toBeGreaterThan(0);
    for (const g of loginGoals(goals)) expect(g).toEqual({ kind: 'login', mode: used(r.events), tapped: expect.any(Array) });
  });

  it('read goals are unchanged', async () => {
    const { r, goals } = stubRig('auto');
    await r.run();
    const reads = goals.filter((g) => g.kind !== 'login');
    expect(reads.length).toBeGreaterThan(0);
    for (const g of reads) expect(Object.keys(g).sort()).toEqual(['account', 'kind']);
  });

  it('autofill: the adapter taps the in-between page itself, and the person taps only Log in', async () => {
    const { r } = stubRig('autofill', { afterLogin: '/step' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(fills(r.host)).toEqual([STUB_SEL.user, STUB_SEL.pass]);
    // Log in was the person's tap (no engine click); Next was the app's.
    expect(r.host.clicks()).toEqual([STUB_SEL.next, STUB_SEL.accounts]);
  });

  it('user_types: the same in-between page is left to the person; the app fills and clicks nothing before home', async () => {
    const { r } = stubRig('user_types', { afterLogin: '/step' }, { typesCredentials: true, tapsNext: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts]);
    // Nothing was read off the bank page before the URL said logged in.
    const firstSnapshot = r.host.log.findIndex((a) => a.op === 'snapshot');
    const firstAppUrl = r.host.log.findIndex((a) => 'url' in a && /\/app\//.test(a.url));
    expect(firstSnapshot).toBeGreaterThanOrEqual(firstAppUrl);
  });
});

describe('E1: autofill waits on a page with nothing to fill', () => {
  it('the person finishes on the bank page: the login is done, not layout_changed', async () => {
    const { r } = stubRig('autofill', { afterLogin: '/wait' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(fills(r.host)).toEqual([STUB_SEL.user, STUB_SEL.pass]);
    expect(r.host.clicks()).toEqual([STUB_SEL.accounts]);
  });

  it('the person never finishes: login_timeout within the one login window', async () => {
    const { r } = stubRig('autofill', { afterLogin: '/wait' }, { typesCredentials: false, leaveWaitPage: false });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_timeout)', 'balance:1234=skipped(login_failed)']);
    expect(summary.steps[0].finishedAt! - t0).toBeLessThan(5 * 60 * 1000 + 60_000);
    expect(r.host.clicks()).toEqual([]);
  });

  it('a login page whose fields were all filled still means the bank refused them (login_rejected)', async () => {
    const { r } = stubRig('autofill', { password: 'WRONG-PASSWORD' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_rejected)', 'balance:1234=skipped(login_failed)']);
    expect(fills(r.host)).toEqual([STUB_SEL.user, STUB_SEL.pass]);
    expect(r.host.clicks()).toEqual([]);
  });
});
