/**
 * Engine fixes from the hdfc-adapter adversarial review (code-review.md):
 * single-page-app clicks that change the page without a reload, the autofill
 * wait being opt-in, a fair window for a page after a slow login, a bank
 * session already open at login, and logout never reading a signed-out page.
 */
import type { Goal } from '../adapter';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { STUB, STUB_SEL, stubAdapter, stubHost, stubLogin, stubPerson, type StubOptions, type StubScenario } from '../testing/stub-bank';
import type { LoginMode } from '../types';
import { rig } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

function rigOf(mode: LoginMode, sc: StubScenario, person: Parameters<typeof stubPerson>[2], o: StubOptions = {}) {
  const goals: Goal[] = [];
  const r = adapterRig({ adapter: stubAdapter({ goals, ...o }), host: (c) => stubHost(c, sc), logins: [stubLogin(mode)] });
  stubPerson(r.clock, r.host, person);
  return { r, goals };
}

describe('review: single-page-app clicks', () => {
  it('R-SPA1: a click that changes nothing the snapshot shows (a radio) is told to the adapter, so it moves on instead of repeating it', async () => {
    const { r, goals } = rigOf('autofill', { afterLogin: '/radio' }, { typesCredentials: false });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(r.host.clicks()).toEqual(['#pick', STUB_SEL.next, STUB_SEL.accounts]);
    expect(goals.some((g) => g.kind === 'login' && g.tapped?.includes('#pick'))).toBe(true);
  });

  it('R-SPA2: the same button again on a page that changed in place (a second popup) is clicked again', async () => {
    const { r } = rigOf('user_types', { afterLogin: '/app/popup1' }, { typesCredentials: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(r.host.clicks()).toEqual(['#later', '#later', STUB_SEL.accounts]);
  });
});

describe('review: the autofill wait on a login page with nothing to fill', () => {
  it('R-E1a: is opt-in; an adapter that does not ask for it still fails such a page as layout_changed (PNB unchanged)', async () => {
    const { r } = rigOf('autofill', { afterLogin: '/wait' }, { typesCredentials: false }, { waitsOnLoginSteps: false });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(layout_changed)', 'balance:1234=skipped(login_failed)']);
  });

  it('R-E1b: a page reached just before the login window ends still gets time for the person to finish', async () => {
    const { r } = rigOf('autofill', { afterLogin: '/wait' }, { typesCredentials: false, tapLoginAfterMs: 290_000, waitPageMs: 30_000 });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
  });
});

describe('review: a bank session already open', () => {
  it.each<LoginMode>(['user_types', 'autofill'])('R-SESSION (%s): the login URL showing a logged-in page fails as session_open; nothing is read, filled or clicked', async (mode) => {
    const { r } = rigOf(mode, { sessionOpen: true }, { typesCredentials: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(session_open)', 'balance:1234=skipped(login_failed)']);
    expect(r.host.log.some((a) => a.op === 'snapshot')).toBe(false);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
  });
});

describe('review: logout reads only logged-in pages', () => {
  it('R-LOGOUT: after a Logout that goes straight to the sign-in page, that page is never read', async () => {
    const counter = { calls: 0 };
    const r = adapterRig({ adapter: stubAdapter({ logout: counter }), host: (c) => stubHost(c, { logoutTo: '/login' }), logins: [stubLogin('user_types')] });
    stubPerson(r.clock, r.host, { typesCredentials: true });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const logoutAt = r.host.log.findIndex((a) => a.op === 'click' && a.selector === STUB_SEL.logout);
    expect(logoutAt).toBeGreaterThan(0);
    expect(r.host.log.slice(logoutAt).some((a) => a.op === 'snapshot')).toBe(false);
    expect(r.host.currentUrl).toBe(`${STUB}/login`);
  });
});

describe('review round 2: engine', () => {
  it('R2-CAP: a click that does nothing on a page whose markup keeps changing is made at most 5 times, then layout_changed', async () => {
    const { r } = rigOf('user_types', { afterLogin: '/app/tick1' }, { typesCredentials: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=failed(layout_changed)']);
    expect(r.host.clicks().filter((s) => s === STUB_SEL.accounts)).toHaveLength(5);
  });

  it('R2-GRACE: the grace for a late page is given once; a person who never finishes still times out near the window', async () => {
    const { r } = rigOf('autofill', { afterLogin: '/wait' }, { typesCredentials: false, tapLoginAfterMs: 290_000, leaveWaitPage: false });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_timeout)', 'balance:1234=skipped(login_failed)']);
    expect(summary.steps[0].finishedAt! - t0).toBeLessThan(5 * 60 * 1000 + 90_000);
  });

  it('R2-FILL: a fill the host refuses because a blocker shows on an unchanged page stops the step after one try', async () => {
    const { r } = rigOf('autofill', {}, { typesCredentials: false });
    // The blocker appears right after the engine first reads the login page, before it fills.
    let shown = false;
    r.host.onSnapshot = (snap) => {
      if (!shown && snap.url === `${STUB}/login`) {
        shown = true;
        // A blocker with content: the host counts a blocker only while it is rendered.
        r.host.pageOverlay('<div class="blocker">Session alert</div>');
      }
    };
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
    expect(r.host.log.filter((a) => a.op === 'refused')).toHaveLength(1);
    expect(fills(r.host)).toEqual([]);
  });
});

describe('review round 3: engine', () => {
  it('R3-FORM: auto with the CAPTCHA in the form, the person typing everything and submitting on the page, is a login, not session_open', async () => {
    let r: ReturnType<typeof rig>;
    r = rig({
      scenario: { layout: 'mobile' },
      answers: [
        {
          onPage: () => {
            r.host.userType('input[name="uid"]', SENTINEL.username);
            r.host.userType('input[name="pwd"]', SENTINEL.password);
            r.host.userType('input[name="cap"]', SENTINEL.captcha);
            r.host.userClick('button.m-submit');
          },
        },
        { value: SENTINEL.otp },
      ],
    });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ kind: 'login', status: 'done' });
    expect(fills(r.host).filter((s) => /uid|pwd/.test(s))).toEqual([]);
  });
});
