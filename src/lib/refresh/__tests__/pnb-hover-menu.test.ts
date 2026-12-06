/**
 * Reproduction for the v0.1.3 phone report (task pnb-account-summary-fix): a PNB login logs in,
 * then the balance and FD steps fail as layout_changed with 'Click "Account Summary"' as the last
 * action. Here the home page hides its submenu with a stylesheet :hover rule, and the host refuses
 * a target that computed style does not draw, as the phone's ScriptBuilder ACTIONABLE rule does.
 * This is one of the mechanisms consistent with the report, not the confirmed one: the real
 * logged-in markup is not seen yet. Synthetic pages and a fake host only; nothing contacts PNB.
 */
import { pnbAdapter } from '../adapters/pnb';
import type { RefreshEvent } from '../events';
import { TargetRefusedError } from '../host';
import { adapterRig } from '../testing/adapter-rig';
import type { FakeHost } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { pnbHost, pnbLogin, SEL } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

const actions = (events: RefreshEvent[]) =>
  events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);

/** Whether computed style (with the page's stylesheet, no hover) draws the target, as native act() judges it, minus the layout box jsdom lacks. */
function drawn(html: string, selector: string): boolean {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument as Document;
    doc.open();
    doc.write(html);
    doc.close();
    const win = doc.defaultView as Window;
    for (let n: Element | null = doc.querySelector(selector); n; n = n.parentElement) {
      const s = win.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || parseFloat(s.opacity) === 0) return false;
    }
    return true;
  } finally {
    frame.remove();
  }
}

/** The phone's click: refused before acting when computed style does not draw the target. */
function withComputedStyleRefusal(host: FakeHost): FakeHost {
  const click = host.click.bind(host);
  host.click = async (selector, guard, signal) => {
    const { html } = await host.snapshot();
    host.log.pop(); // the check's own snapshot is not an engine action
    if (!drawn(html, selector)) throw new TargetRefusedError('NOT_ACTIONABLE');
    return click(selector, guard, signal);
  };
  return host;
}

function rig() {
  const login = pnbLogin();
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => withComputedStyleRefusal(pnbHost(c, { menuHiddenByStylesheet: true, otp: false }, [login.id])),
    logins: [login],
    answers: [{ value: SENTINEL.captcha }],
  });
}

describe('PNB: Account Summary item in the markup, drawn only while the menu is hovered', () => {
  it('matches the phone symptom: the item is clicked directly, the host refuses it, every read is layout_changed', async () => {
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
    expect(r.host.clicks()).not.toContain(SEL.manageAccounts);
  });

  // Records the wanted outcome. Expected to fail until the menu's real opening mechanism is known
  // and handled; it then becomes a plain test.
  it.failing('desired: the summary is read', async () => {
    const r = rig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
  });
});
