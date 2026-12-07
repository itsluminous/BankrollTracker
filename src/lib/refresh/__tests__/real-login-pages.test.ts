/**
 * Regression tests on the REAL public pre-login pages of PNB and HDFC
 * (__fixtures__/<bank>/real, saved by a load-only probe; see real.json). The
 * first refresh on a phone failed every login on these pages: PNB opened a
 * landing page with no login on it and the Retail login was on a site the
 * adapter did not allow; HDFC's every fill and click was refused because an
 * always-present, empty session-alert wrapper counted as a security prompt,
 * and its Login control is an input, not a button.
 *
 * The fake host here stands in for the phone's bank WebView: it refuses an
 * action while a blocker shows. No browser, no network (blockNetwork).
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import { pnbAdapter } from '../adapters/pnb';
import type { BankAdapter, Goal, ParsedPage } from '../adapter';
import { adapterRig, fills } from '../testing/adapter-rig';
import { PageChangedError, type ActGuard } from '../host';
import type { SecretRef } from '../secrets';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();
// For the HDFC logins run through the engine: each of its reads of the real 80 KB page is a fresh
// parse and classify, as on the phone. About 1.5 s on a developer machine and over 5 s on a slow
// CI runner, past Jest's default 5 s.
const ENGINE_ON_REAL_PAGE_MS = 30_000;

interface RealPage {
  file: string;
  url: string;
  title: string;
  html: string;
}

function realPages(bank: 'pnb' | 'hdfc'): RealPage[] {
  const dir = path.join(__dirname, '..', '__fixtures__', bank);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'real.json'), 'utf8')) as { pages: Omit<RealPage, 'html'>[] };
  return manifest.pages.map((p) => ({ ...p, html: fs.readFileSync(path.join(dir, p.file), 'utf8') }));
}

const page = (bank: 'pnb' | 'hdfc', file: string) => realPages(bank).find((p) => p.file === file) as RealPage;

/** As the engine parses a snapshot: scripts are already gone from these pages. */
function parsed(p: RealPage): ParsedPage {
  return { url: p.url, title: p.title, doc: new DOMParser().parseFromString(p.html, 'text/html') };
}

/** The person never acts in these tests: a short login window keeps the waits on these big pages fast. */
const OPTIONS = { userWaitMs: 20_000 };

const LOGIN = (mode: LoginMode): Goal => ({ kind: 'login', mode });
const BALANCE: Goal = { kind: 'balance', account: { id: 'a', kind: 'savings', last4: '1234', hasFds: false } } as Goal;

/**
 * A host that refuses the first fill on an unchanged page. On the phone only a rendered blocker
 * does that (the document, origin and navigation are all part of the page state), so the engine
 * must stop and not try again, even though the markup alone shows no rendered blocker.
 */
class RefusesFirstFill extends FakeHost {
  refusedOnce = false;
  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    if (!this.refusedOnce) {
      this.refusedOnce = true;
      throw new PageChangedError();
    }
    return super.fill(selector, value, guard, signal);
  }
}

function host(
  clock: ConstructorParameters<typeof FakeHost>[0]['clock'],
  adapter: BankAdapter,
  pages: RealPage[],
  loginId: string,
  startPage: RealPage,
  Host: typeof FakeHost = FakeHost,
): FakeHost {
  const map: Record<string, FakePage> = {};
  const onFill: Record<string, Record<string, Transition>> = {};
  for (const p of pages) {
    map[p.url] = { html: p.html, title: p.title };
    // HDFC's page script opens the password step when the Customer ID field gets focus (the fill
    // gives it focus): every .login-step-2 loses slide-collapsed. See hdfc-step2.test.ts.
    if (adapter === hdfcAdapter && p.html.includes('id="password-slide-wrapper"')) {
      map[`${p.url}#step-2-open`] = { html: p.html.replace(/class="login-step-2([^"]*?) slide-collapsed"/g, 'class="login-step-2$1"'), title: p.title };
      onFill[p.url] = { 'input[aria-label="Enter Customer ID/User ID"]': { morph: `${p.url}#step-2-open` } };
    }
  }
  const redirects: Record<string, string> = adapter.loginUrl === startPage.url ? {} : { [adapter.loginUrl]: startPage.url };
  return new Host({ pages: map, fills: onFill, redirects, clock, secrets: fixedSecrets({ [loginId]: { username: 'SENTINEL-USER', password: 'SENTINEL-PASS' } }) });
}

function target(bank: 'PNB' | 'HDFC', mode: LoginMode): LoginTarget {
  return { id: `${bank.toLowerCase()}-real`, bank, label: `${bank} - real page`, loginMode: mode, accounts: [{ id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: false }] };
}

describe('PNB on its real pre-login pages', () => {
  const landing = page('pnb', 'real/landing.html');
  const userIdPage = page('pnb', 'real/login-userid.html');
  const SEL_USER = '[id="AuthenticationFG.USER_PRINCIPAL"]';
  const SEL_CONTINUE = '[id="STU_VALIDATE_CREDENTIALS"]';

  it('opens the login on the Retail site the landing page links to, and allows that site', () => {
    const doc = parsed(landing).doc;
    const hrefs = Array.from(doc.querySelectorAll('a[href]'))
      .map((a) => (a.getAttribute('href') as string).trim())
      .filter((h) => h.startsWith('https://iretail.pnb.bank.in/corp/AuthenticationController'));
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs).toContain(pnbAdapter.loginUrl);
    expect(pnbAdapter.origins).toContain(new URL(pnbAdapter.loginUrl).origin);
    expect(pnbAdapter.urlState(userIdPage.url)).toBe('pre_login');
  });

  it('the Retail page is the User ID step: User ID field and Continue, nothing else asked', () => {
    const p = parsed(userIdPage);
    const c = pnbAdapter.classify(p);
    expect(c.view).toBe('login');
    expect(c.notice).toBeUndefined();
    expect(pnbAdapter.loginForm(p, c)).toEqual({ username: SEL_USER, submit: SEL_CONTINUE });
    expect(p.doc.querySelectorAll(SEL_USER)).toHaveLength(1);
    expect(p.doc.querySelector(SEL_CONTINUE)?.getAttribute('value')).toBe('Continue');
    for (const mode of ['user_types', 'autofill', 'auto'] as const) {
      expect(pnbAdapter.next(LOGIN(mode), p, c)).toEqual({ type: 'needs_user', kind: 'login' });
    }
  });

  it('the old landing page is known, but a login never starts from it, and mid-read it means the session ended', () => {
    const p = parsed(landing);
    const c = pnbAdapter.classify(p);
    expect(c.view).toBe('login');
    expect(pnbAdapter.loginForm(p, c)).toBeNull();
    expect(pnbAdapter.next(LOGIN('auto'), p, c)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(pnbAdapter.next(BALANCE, p, c)).toEqual({ type: 'needs_user', kind: 'login' });
  });

  it('autofill through the engine: the app types the User ID on the real page (then waits for the person)', async () => {
    const login = target('PNB', 'autofill');
    const r = adapterRig({ adapter: pnbAdapter, host: (clock) => host(clock, pnbAdapter, [landing, userIdPage], login.id, userIdPage), logins: [login], options: OPTIONS });
    const summary = await r.run();
    expect(fills(r.host)).toEqual([SEL_USER]);
    expect(r.host.log.filter((a) => a.op === 'refused')).toEqual([]);
    // Nobody taps Continue in this test, so the login ends waiting for the person.
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
  });
});

describe('HDFC on its real sign-in page', () => {
  const login = page('hdfc', 'real/login.html');
  const SEL_USER = 'input[aria-label="Enter Customer ID/User ID"]';
  const SEL_PASS = 'input[aria-label="Enter Password"]';

  it('the page has the always-present empty session-alert wrapper, but it is not a security prompt', () => {
    const p = parsed(login);
    const wrapper = p.doc.querySelector('#multi-tab-active-session-alert-modal');
    expect(wrapper?.getAttribute('aria-modal')).toBe('true');
    expect(Array.from(wrapper?.children ?? []).every((ch) => ch.hasAttribute('hidden'))).toBe(true);
    expect(hdfcAdapter.classify(p).view).toBe('login');
  });

  it('its Login control is the submit input the page really has', () => {
    const p = parsed(login);
    const form = hdfcAdapter.loginForm(p, hdfcAdapter.classify(p));
    expect(form).toMatchObject({ username: SEL_USER, password: SEL_PASS });
    const submit = p.doc.querySelectorAll(form?.submit as string);
    expect(submit).toHaveLength(1);
    expect(submit[0].tagName).toBe('INPUT');
    expect(submit[0].getAttribute('type')).toBe('submit');
  });

  it('autofill through the engine: Customer ID and password are typed, nothing is refused, Login is left to the person', async () => {
    const t = target('HDFC', 'autofill');
    const r = adapterRig({ adapter: hdfcAdapter, host: (clock) => host(clock, hdfcAdapter, [login], t.id, login), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.log.filter((a) => a.op === 'refused')).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
  }, ENGINE_ON_REAL_PAGE_MS);

  it('auto through the engine: the app taps the real Login input after typing', async () => {
    const t = target('HDFC', 'auto');
    const r = adapterRig({ adapter: hdfcAdapter, host: (clock) => host(clock, hdfcAdapter, [login], t.id, login), logins: [t], options: OPTIONS });
    await r.run();
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.log.filter((a) => a.op === 'refused')).toEqual([]);
    expect(r.host.clicks()).toEqual(['input#kc-login']);
  }, ENGINE_ON_REAL_PAGE_MS);

  it('a refusal on the unchanged page stops at once: the host saw a blocker showing, so nothing is typed or retried', async () => {
    const t = target('HDFC', 'autofill');
    const r = adapterRig({ adapter: hdfcAdapter, host: (clock) => host(clock, hdfcAdapter, [login], t.id, login, RefusesFirstFill), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect((r.host as RefusesFirstFill).refusedOnce).toBe(true);
    expect(fills(r.host)).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
  });

  it('the same empty wrapper on a logged-in page is not a dialog: it neither stops the read nor counts as a prompt', () => {
    const wrapper = parsed(login).doc.querySelector('#multi-tab-active-session-alert-modal')?.outerHTML as string;
    expect(wrapper).toContain('Another Login Detected');
    const dir = path.join(__dirname, '..', '__fixtures__', 'hdfc');
    const html = fs.readFileSync(path.join(dir, 'desktop', 'dashboard.html'), 'utf8');
    const url = 'https://now.hdfc.bank.in/retail-app/dashboard?fx=d-dashboard';
    const plain: ParsedPage = { url, title: 'HDFC Bank', doc: new DOMParser().parseFromString(html, 'text/html') };
    const withWrapper: ParsedPage = { url, title: 'HDFC Bank', doc: new DOMParser().parseFromString(html.replace('</body>', `${wrapper}</body>`), 'text/html') };
    expect(hdfcAdapter.classify(withWrapper)).toEqual(hdfcAdapter.classify(plain));
    expect(hdfcAdapter.next(BALANCE, withWrapper, hdfcAdapter.classify(withWrapper))).toEqual(hdfcAdapter.next(BALANCE, plain, hdfcAdapter.classify(plain)));
    // Once HDFC shows the wrapper's content, it is a dialog the app does not know: the read stops.
    const shown = wrapper.replace(/ hidden=""/g, '');
    const showing: ParsedPage = { url, title: 'HDFC Bank', doc: new DOMParser().parseFromString(html.replace('</body>', `${shown}</body>`), 'text/html') };
    expect(hdfcAdapter.next(BALANCE, showing, hdfcAdapter.classify(showing))).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // A dialog with no children at all (an overlay drawn by CSS) still stops the read, as before.
    const overlay: ParsedPage = { url, title: 'HDFC Bank', doc: new DOMParser().parseFromString(html.replace('</body>', '<div role="dialog" aria-modal="true" class="spinner-overlay"></div></body>'), 'text/html') };
    expect(hdfcAdapter.next(BALANCE, overlay, hdfcAdapter.classify(overlay))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  const RESET_MODAL =
    '<div class="bb-modal" role="dialog" aria-modal="true"><h2>Please reset your password!</h2><button data-role="reset-password">Reset Password</button><button>Close</button></div>';

  it('a VISIBLE reset-password modal on the same real page still stops the login before anything is typed', async () => {
    const t = target('HDFC', 'auto');
    const withModal = { ...login, html: login.html.replace('</body>', `${RESET_MODAL}</body>`) };
    const r = adapterRig({ adapter: hdfcAdapter, host: (clock) => host(clock, hdfcAdapter, [withModal], t.id, withModal), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(security_prompt)');
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
  });

  it('a reset-password modal drawn after the engine\'s last read, right before the fill, is refused by the host: nothing is typed', async () => {
    const t = target('HDFC', 'auto');
    class DrawsModalOnFill extends FakeHost {
      async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
        this.pageOverlay(RESET_MODAL);
        return super.fill(selector, value, guard, signal);
      }
    }
    const r = adapterRig({ adapter: hdfcAdapter, host: (clock) => host(clock, hdfcAdapter, [login], t.id, login, DrawsModalOnFill), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect(r.host.log.filter((a) => a.op === 'refused')).toHaveLength(1);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    // Then the engine's own read sees the prompt: the run stops as a security prompt.
    expect(stepCodes(summary)[0]).toBe('login=failed(security_prompt)');
  });
});
