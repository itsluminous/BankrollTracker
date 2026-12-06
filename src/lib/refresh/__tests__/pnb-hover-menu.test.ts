/**
 * The v0.1.3 phone report (task pnb-account-summary-fix): a PNB login logs in, then the balance and
 * FD steps fail as layout_changed with 'Click "Account Summary"' as the last action. PNB's real menu
 * (__fixtures__/pnb/real/home-menu.html) keeps the Account Summary link in the page and shows its
 * panel only on CSS :hover, which the app cannot give; the phone's host refuses a target computed
 * style does not draw. The test host here refuses the same way. Nothing contacts PNB.
 */
import * as fs from 'fs';
import * as path from 'path';
import { pnbAdapter, summaryLink } from '../adapters/pnb';
import type { RefreshEvent } from '../events';
import { TargetRefusedError } from '../host';
import { adapterRig } from '../testing/adapter-rig';
import type { FakeHost } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { PNB, PNB_EXPIRED, PNB_FIXTURES, PNB_SUMMARY_LINK, pnbHost, pnbLogin, SEL, type PnbScenario } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

const REAL_MENU = fs.readFileSync(path.join(PNB_FIXTURES, 'real', 'home-menu.html'), 'utf8');
const HOME_URL = `${PNB}/corp/Finacle?bwayparam=SCRUBBED-Dashboard`;

const actions = (events: RefreshEvent[]) =>
  events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);

/** A live jsdom document (stylesheets apply), for computed-style checks. */
function live<T>(html: string, read: (doc: Document) => T): T {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument as Document;
    doc.open();
    doc.write(html);
    doc.close();
    return read(doc);
  } finally {
    frame.remove();
  }
}

/** Native act() without the layout box jsdom lacks: computed display / visibility / opacity up the tree. */
function drawn(html: string, selector: string): boolean {
  return live(html, (doc) => {
    const win = doc.defaultView as Window;
    const el = doc.querySelector(selector);
    if (!el) return false;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const s = win.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || parseFloat(s.opacity) === 0) return false;
    }
    return true;
  });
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

function rig(sc: PnbScenario = {}) {
  const login = pnbLogin();
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => withComputedStyleRefusal(pnbHost(c, { realMenu: true, otp: false, ...sc }, [login.id])),
    logins: [login],
    answers: [{ value: SENTINEL.captcha }],
  });
}

const navigations = (host: FakeHost) => host.log.filter((a) => a.op === 'navigate').map((a) => (a as { url: string }).url);

describe('PNB real menu: the Account Summary panel shows only on :hover', () => {
  it('the fixture is the menu the phone saw: the item is in the markup, not drawn, and Manage Accounts is the link itself', () => {
    expect(drawn(REAL_MENU, SEL.summaryItem)).toBe(false);
    expect(drawn(REAL_MENU, 'a[id="Manage_Accounts"]')).toBe(true);
    // The selector the adapter used before this fix matched nothing on the real menu.
    expect(live(REAL_MENU, (d) => d.querySelector('[id="Manage_Accounts"] > a'))).toBeNull();
    expect(REAL_MENU).not.toMatch(/bwayparam=(?!SCRUBBED-)/);
  });

  it('follows the item\'s own link and reads every step (failed as layout_changed on master)', async () => {
    const r = rig();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance])).toEqual([
      ['pnb-1-acc-1234', 123456.78],
      ['pnb-1-acc-5678', -2500],
    ]);
    expect(navigations(r.host).filter((u) => u === PNB_SUMMARY_LINK)).toHaveLength(1);
    // The hidden item and the menu are never clicked; the popup's OK and the FD pages still are.
    expect(r.host.clicks()).not.toContain(SEL.summaryItem);
    expect(r.host.clicks()).not.toContain(SEL.manageAccounts);
    expect(r.host.clicks()).toContain(SEL.popupOk);
    expect(actions(r.events)).toContain('Open Account Summary');
    // The link (it carries PNB's session token) never reaches the event stream.
    expect(JSON.stringify(r.events)).not.toContain('bwayparam');
  });

  it('a bank that answers the link with the same dashboard again: the link is never opened twice in the login', async () => {
    const r = rig({ summaryLinkGoes: 'home' });
    const summary = await r.run();
    expect(stepCodes(summary).slice(1)).toEqual([
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    expect(navigations(r.host).filter((u) => u === PNB_SUMMARY_LINK)).toHaveLength(1);
  });
});

describe('PNB v0.1.4 phone report: "Your Session has expired" after Open Account Summary', () => {
  it('the request registers late (as on the phone) and links are single-use: the link is opened once and the summary is read (failed on v0.1.4)', async () => {
    const r = rig({ singleUseLinks: true, navigateLatencyMs: 300 });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(navigations(r.host).filter((u) => u === PNB_SUMMARY_LINK)).toHaveLength(1);
    expect(r.host.log.some((a) => a.op === 'navigate' && a.url === PNB_EXPIRED)).toBe(false);
  });

  it("PNB's session-expired page ends the login's reads as session_lost with no reload", async () => {
    const r = rig({ summaryLinkGoes: 'expired' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(session_lost)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
    ]);
    expect(navigations(r.host).filter((u) => u === PNB_SUMMARY_LINK)).toHaveLength(1);
    expect(navigations(r.host)).toHaveLength(2); // the login page, then the one summary link
  });

  it('the session-expired page after opening an FD row ends the FD step as session_lost', async () => {
    const r = rig({ fdGoes: 'expired' });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(session_lost)', 'balance:5678=skipped(login_failed)']);
    // The balance read before the session ended is kept; nothing is loaded after the expired page.
    expect(r.sink.saves.map((s) => [s.accountId, s.balance])).toContainEqual(['pnb-1-acc-1234', 123456.78]);
    expect(navigations(r.host)).toHaveLength(2);
    expect(r.host.log[r.host.log.length - 1]).not.toMatchObject({ op: 'navigate' });
  });

  it('the session-expired page is session_lost only during a read and only without a menu', () => {
    const exp = new DOMParser().parseFromString(
      '<html><head><title>PNB E-Banking</title></head><body><h3>Error</h3><p>Your Session has expired.</p></body></html>',
      'text/html',
    );
    const page = { url: `${PNB}/corp/Finacle`, title: 'PNB E-Banking', doc: exp };
    const c = pnbAdapter.classify(page);
    expect(c.view).toBe('unknown');
    const balance = { kind: 'balance' as const, account: { id: 'a', kind: 'savings' as const, last4: '1234', hasFds: false } };
    expect(pnbAdapter.next(balance, page, c)).toEqual({ type: 'blocked', reason: 'session_lost' });
    expect(pnbAdapter.next({ kind: 'login' }, page, c)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    const withMenu = new DOMParser().parseFromString(REAL_MENU.replace('</body>', '<p>Your session has expired soon? Log in again.</p></body>'), 'text/html');
    const p2 = { url: HOME_URL, title: '', doc: withMenu };
    expect(pnbAdapter.next(balance, p2, pnbAdapter.classify(p2))).toMatchObject({ type: 'navigate' });
  });
});

describe('summaryLink: only PNB\'s own menu address', () => {
  const page = `${PNB}/corp/Finacle?bwayparam=SCRUBBED-Dashboard`;
  const doc = (href: string | null, extra = '') => {
    const a = href === null ? '<a id="Account-Details_Account-Summary">Account Summary</a>' : `<a id="Account-Details_Account-Summary" href="${href}">Account Summary</a>`;
    return new DOMParser().parseFromString(`<ul><li>${a}</li>${extra}</ul>`, 'text/html');
  };

  it('resolves the real relative link against the page', () => {
    expect(summaryLink(doc('Finacle?bwayparam=abc'), page)).toBe(`${PNB}/corp/Finacle?bwayparam=abc`);
    expect(summaryLink(doc('/corp/Finacle?bwayparam=abc#x'), page)).toBe(`${PNB}/corp/Finacle?bwayparam=abc`);
  });

  it.each([
    ['no href', null],
    ['empty', ''],
    ['javascript:', 'javascript:void(0);'],
    ['another site', 'https://evil.example/corp/Finacle?bwayparam=abc'],
    ['protocol-relative', '//evil.example/corp/Finacle?bwayparam=abc'],
    ['the landing site', 'https://ibanking.pnb.bank.in/corp/Finacle?bwayparam=abc'],
    ['plain http', 'http://iretail.pnb.bank.in/corp/Finacle?bwayparam=abc'],
    ['credentials in the URL', 'https://u:p@iretail.pnb.bank.in/corp/Finacle?bwayparam=abc'],
    ['another path', 'Logout?bwayparam=abc'],
    ['no query', 'Finacle'],
  ])('%s: null', (_n, href) => {
    expect(summaryLink(doc(href), page)).toBeNull();
  });

  it('two copies of the menu: the first link when every copy is a menu link, else null', () => {
    expect(summaryLink(doc('Finacle?a=1', '<li><a id="Account-Details_Account-Summary" href="Finacle?a=2">x</a></li>'), page)).toBe(`${PNB}/corp/Finacle?a=1`);
    expect(summaryLink(doc('Finacle?a=1', '<li><a id="Account-Details_Account-Summary" href="https://evil.example/x?a=2">x</a></li>'), page)).toBeNull();
  });

  it('an item that is not a link: null', () => {
    const span = new DOMParser().parseFromString('<span id="Account-Details_Account-Summary">x</span>', 'text/html');
    expect(summaryLink(span, page)).toBeNull();
  });

  it.each([
    ['hidden', '<li hidden>'],
    ['inert', '<li inert>'],
    ['aria-hidden', '<li aria-hidden="true">'],
    ['inline display:none', '<li style="display: none">'],
    ['inline visibility:hidden', '<li style="visibility:hidden">'],
  ])('a link its markup hides (%s on an ancestor): null', (_n, li) => {
    const d = new DOMParser().parseFromString(`<ul>${li}<a id="Account-Details_Account-Summary" href="Finacle?a=1">x</a></li></ul>`, 'text/html');
    expect(summaryLink(d, page)).toBeNull();
  });

  it('on the real menu page: the summary link, so the adapter navigates instead of clicking', () => {
    const d = new DOMParser().parseFromString(REAL_MENU, 'text/html');
    const c = pnbAdapter.classify({ url: HOME_URL, title: '', doc: d });
    expect(c.view).toBe('home');
    expect(pnbAdapter.next({ kind: 'balance', account: { id: 'a', kind: 'savings', last4: '1234', hasFds: false } }, { url: HOME_URL, title: '', doc: d }, c)).toEqual({
      type: 'navigate',
      url: PNB_SUMMARY_LINK,
      label: 'Account Summary',
    });
  });
});
