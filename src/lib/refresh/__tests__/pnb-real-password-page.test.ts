/**
 * PNB on its REAL password + CAPTCHA page (__fixtures__/pnb/real/login-password.html,
 * reached once by typing a User ID and pressing Continue; see real.json). On the
 * phone both PNB logins reached this page and failed as host_error before
 * anything was typed: the engine asked the host to copy the CAPTCHA picture
 * from a guessed element that the page does not have.
 *
 * Runs the engine over the Capacitor host and the fake BankWebView plugin, as
 * the app does, so native refusal codes take the same path as on the phone.
 * No browser and no network (blockNetwork).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Goal, ParsedPage } from '../adapter';
import { pnbAdapter } from '../adapters/pnb';
import { FakeClock } from '../clock';
import { RefreshEngine } from '../engine';
import type { RefreshEvent } from '../events';
import { CapacitorRefreshHost } from '../hosts';
import { FakeBankWebViewPlugin, NativeError } from '../hosts/testing/fake-plugin';
import { MemoryResultSink } from '../prompter';
import { MemoryRefreshStore } from '../storage';
import { FakeHost, fixedSecrets } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { ScriptedPrompter, settle, type Answer } from '../testing/scenario';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();

const DIR = path.join(__dirname, '..', '__fixtures__', 'pnb');
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8');
// The real Continue is disabled until the page's own onkeyup validate() runs; the native fill sends
// that keyup (shown on the real page's script in the earlier login-page fix). The fake host runs no
// page script, so it is served as the page looks once the User ID is in.
const USER_ID_HTML = read('real/login-userid.html').replace(/(id="STU_VALIDATE_CREDENTIALS"[^>]*?) disabled=""/, '$1');
const PASSWORD_HTML = read('real/login-password.html');
const PASSWORD_URL = 'https://iretail.pnb.bank.in/corp/AuthenticationController';
const TITLE = 'PNB E-Banking:Existing users login';

const SEL_USER = '[id="AuthenticationFG.USER_PRINCIPAL"]';
const SEL_CONTINUE = '[id="STU_VALIDATE_CREDENTIALS"]';
const SEL_PASSWORD = '[id="AuthenticationFG.ACCESS_CODE"]';
const SEL_CAPTCHA = '[id="AuthenticationFG.ENTERED_CAPTCHA_CODE"]';

const USERNAME = 'SENTINEL-USER';
const PASSWORD = 'SENTINEL-PASS';

function parsedPassword(): ParsedPage {
  return { url: PASSWORD_URL, title: TITLE, doc: new DOMParser().parseFromString(PASSWORD_HTML, 'text/html') };
}

function target(mode: LoginMode): LoginTarget {
  return { id: 'pnb-real', bank: 'PNB', label: 'PNB - real page', loginMode: mode, accounts: [{ id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: false }] };
}

/** What the person does on the bank page, and how the native plugin answers a CAPTCHA capture. */
interface Setup {
  mode?: LoginMode;
  answers?: Answer[];
  /** A native code for every captureRect, or 'svg' for a capture that is not a PNG. */
  capture?: string | 'svg';
  /** A native code for the password fill (refused before typing); `once` refuses only the first. */
  passwordFill?: string;
  passwordFillOnce?: boolean;
  /** The adapter to run (default PNB's). */
  adapter?: typeof pnbAdapter;
  /** After this many ms, the person types `typed` into the CAPTCHA field on the bank page. */
  personTypes?: { afterMs: number; typed: string };
}

class TestPlugin extends FakeBankWebViewPlugin {
  capture?: string;
  passwordFill?: string;
  passwordFillOnce = false;
  async captureRect(o: { selector: string }): Promise<{ mime: string; base64: string; width: number; height: number }> {
    if (this.capture === 'svg') {
      await super.captureRect(o);
      return { mime: 'image/svg+xml', base64: 'PHN2Zy8+', width: 140, height: 50 };
    }
    if (this.capture) {
      this.calls.push({ method: 'captureRect', json: JSON.stringify(o) });
      throw new NativeError(this.capture);
    }
    return super.captureRect(o);
  }
  async fill(o: { selector: string; value: string; guard: import('../hosts/bank-webview-plugin').NativeGuard }): Promise<void> {
    if (this.passwordFill && o.selector === SEL_PASSWORD) {
      const code = this.passwordFill;
      if (this.passwordFillOnce) this.passwordFill = undefined;
      this.calls.push({ method: 'refusedFill' as never, json: JSON.stringify({ selector: o.selector }) });
      throw new NativeError(code);
    }
    return super.fill(o);
  }
}

function setup(s: Setup = {}) {
  const clock = new FakeClock();
  const login = target(s.mode ?? 'auto');
  const fake = new FakeHost({
    pages: { [pnbAdapter.loginUrl]: { html: USER_ID_HTML, title: TITLE }, [PASSWORD_URL]: { html: PASSWORD_HTML, title: TITLE } },
    clicks: { [pnbAdapter.loginUrl]: { [SEL_CONTINUE]: { goto: PASSWORD_URL } } },
    clock,
    secrets: fixedSecrets({ [login.id]: { username: USERNAME, password: PASSWORD } }),
  });
  const plugin = new TestPlugin(fake);
  plugin.capture = s.capture;
  plugin.passwordFill = s.passwordFill;
  plugin.passwordFillOnce = s.passwordFillOnce ?? false;
  const adapter = s.adapter ?? pnbAdapter;
  const host = new CapacitorRefreshHost({ plugin, adapters: [adapter], secrets: fixedSecrets({ [login.id]: { username: USERNAME, password: PASSWORD } }), clock });
  const store = new MemoryRefreshStore();
  const prompter = new ScriptedPrompter(clock, [...(s.answers ?? [])]);
  const events: RefreshEvent[] = [];
  let n = 0;
  // A 60 s window for the person (default 5 min) keeps the waits on this big page quick.
  const engine = new RefreshEngine({ host, adapters: [adapter], store, sink: new MemoryResultSink(), prompter, clock, newId: () => `rp-${++n}` }, { userWaitMs: 60_000 });
  if (s.personTypes) {
    const { afterMs, typed } = s.personTypes;
    void clock.sleep(afterMs).then(() => fake.userType(SEL_CAPTCHA, typed));
  }
  const run = () => settle(clock, engine.run({ recordDate: '2026-12-06', mode: 'full', logins: [login], onEvent: (e) => events.push(e) }));
  const fills = () => plugin.calls.filter((c) => c.method === 'fill').map((c) => JSON.parse(c.json).selector as string);
  const clicks = () => plugin.calls.filter((c) => c.method === 'click').map((c) => JSON.parse(c.json).selector as string);
  const refusedSubmits = async () => (await store.getLoginPolicy(login.id))?.loginAttempts?.refusedSubmits ?? 0;
  return { clock, fake, plugin, store, prompter, events, run, fills, clicks, refusedSubmits, login };
}

const LOGIN = (mode: LoginMode): Goal => ({ kind: 'login', mode });

describe('PNB real password + CAPTCHA page: the adapter', () => {
  it('recognizes the password form with the page\'s own password field, CAPTCHA field and picture', () => {
    const p = parsedPassword();
    const c = pnbAdapter.classify(p);
    expect(c.view).toBe('login');
    expect(c.notice).toBeUndefined();
    const form = pnbAdapter.loginForm(p, c);
    expect(form).toMatchObject({ password: SEL_PASSWORD, captcha: { input: SEL_CAPTCHA } });
    expect(form?.username).toBeUndefined();
    const one = (sel: string) => {
      const all = p.doc.querySelectorAll(sel);
      expect(all).toHaveLength(1);
      return all[0];
    };
    expect(one(SEL_PASSWORD).getAttribute('type')).toBe('password');
    expect(one(SEL_CAPTCHA).getAttribute('type')).toBe('text');
    // The CAPTCHA picture is an <img> whose src is an inline PNG, not a canvas or a frame.
    const img = one(form?.captcha?.image as string);
    expect(img.tagName).toBe('IMG');
    expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    // The on-page fallback knows how many characters the CAPTCHA field takes (its maxlength).
    expect(form?.captcha?.length).toBe(Number(one(SEL_CAPTCHA).getAttribute('maxlength')));
    expect(form?.captcha?.length).toBe(6);
    for (const mode of ['user_types', 'autofill', 'auto'] as const) expect(pnbAdapter.next(LOGIN(mode), p, c)).toEqual({ type: 'needs_user', kind: 'login' });
  });

  it('its Log In control is the page\'s "Log In" submit input (PNB.py clicks the text "Log In"), not the CAPTCHA Refresh button', () => {
    const p = parsedPassword();
    const form = pnbAdapter.loginForm(p, pnbAdapter.classify(p));
    const submit = p.doc.querySelectorAll(form?.submit as string);
    expect(submit).toHaveLength(1);
    expect(submit[0].tagName).toBe('INPUT');
    expect(submit[0].getAttribute('type')?.toLowerCase()).toBe('submit');
    expect(submit[0].getAttribute('value')).toBe('Log In');
    expect(submit[0].id).not.toBe('REFRESH_CAPTCHA');
  });
});

describe('PNB real password + CAPTCHA page through the engine (auto)', () => {
  it('copies the real CAPTCHA picture into the app, then types password and CAPTCHA and taps Log In once', async () => {
    const r = setup({ answers: [{ value: 'ABC123' }] });
    const summary = await r.run();
    expect(r.prompter.requests).toHaveLength(1);
    expect(r.prompter.requests[0].image?.mime).toBe('image/png');
    expect(r.fills()).toEqual([SEL_USER, SEL_PASSWORD, SEL_CAPTCHA]);
    expect(r.clicks().slice(0, 1)).toEqual([SEL_CONTINUE]);
    expect(r.clicks().filter((s) => s !== SEL_CONTINUE)).toHaveLength(1);
    // The fake bank has no page after Log In, so the same page back reads as the password refused.
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
  });

  describe.each([
    ['capture refused', 'NOT_ACTIONABLE'],
    ['picture element missing', 'NOT_FOUND'],
    ['capture failed', 'CAPTURE_FAILED'],
    ['capture is not a PNG', 'svg'],
  ])('when the CAPTCHA picture cannot be read (%s)', (_name, capture) => {
    it('asks for the CAPTCHA on the bank page, types nothing until the person has typed it, then types the password and taps Log In once', async () => {
      const r = setup({ capture, personTypes: { afterMs: 20_000, typed: 'ABC123' } });
      let fillsWhenTyped: string[] = [];
      void r.clock.sleep(19_999).then(() => {
        fillsWhenTyped = r.fills();
      });
      const summary = await r.run();
      const asks = r.events.filter((e) => e.type === 'needs_user');
      // The on-page prompt says the app finishes the login, so the person does not tap Log In.
      expect(asks.some((e) => e.type === 'needs_user' && e.kind === 'captcha' && e.inApp === false && e.appFinishes === true)).toBe(true);
      expect(r.prompter.requests).toEqual([]);
      // Before the person typed the CAPTCHA, only the User ID was typed.
      expect(fillsWhenTyped).toEqual([SEL_USER]);
      // The app never types the CAPTCHA itself: the person did.
      expect(r.fills()).toEqual([SEL_USER, SEL_PASSWORD]);
      expect(r.clicks().filter((s) => s !== SEL_CONTINUE)).toHaveLength(1);
      // The fake bank has no page after Log In, so the same page back reads as the password refused.
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    });

    it('if the person never types it, the login times out with no password typed and no submit counted', async () => {
      const r = setup({ capture });
      const summary = await r.run();
      expect(stepCodes(summary)[0]).toBe('login=failed(captcha_timeout)');
      expect(r.fills()).toEqual([SEL_USER]);
      expect(r.clicks()).toEqual([SEL_CONTINUE]);
      expect(await r.refusedSubmits()).toBe(0);
    });
  });

  it('a CAPTCHA field that is already full when the app asks (kept from the last try) is not taken: nothing is typed until it was seen not full', async () => {
    const r = setup({ capture: 'NOT_FOUND' });
    // Full before the prompt (the bank kept the last value), and never changed afterwards.
    r.fake.onSnapshot = () => {
      if (r.fake.currentUrl === PASSWORD_URL && !r.fake.hasFilledFields()) r.fake.userType(SEL_CAPTCHA, 'OLD123');
    };
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(captcha_timeout)');
    expect(r.fills()).toEqual([SEL_USER]);
    expect(await r.refusedSubmits()).toBe(0);
  });

  it('a CAPTCHA typed only partly on the page is not submitted', async () => {
    const r = setup({ capture: 'NOT_FOUND', personTypes: { afterMs: 20_000, typed: 'AB1' } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(captcha_timeout)');
    expect(r.fills()).toEqual([SEL_USER]);
    expect(r.clicks()).toEqual([SEL_CONTINUE]);
  });

  it.each(['NOT_ACTIONABLE', 'NOT_FOUND'])('a native %s refusal of the password fill (before typing) is layout_changed and takes back the password count', async (code) => {
    const r = setup({ passwordFill: code, answers: [{ value: 'ABC123' }] });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
    expect(await r.refusedSubmits()).toBe(0);
    expect(r.clicks()).toEqual([SEL_CONTINUE]);
  });

  it('a password fill refused as PAGE_CHANGED keeps its count (the change may be the person submitting a password they typed)', async () => {
    const r = setup({ passwordFill: 'PAGE_CHANGED', passwordFillOnce: true, answers: [{ value: 'ABC123' }, { value: 'XYZ789' }] });
    await r.run();
    expect(r.plugin.calls.filter((c) => (c.method as string) === 'refusedFill')).toHaveLength(1);
    expect(r.fills().filter((sel) => sel === SEL_PASSWORD)).toHaveLength(1);
    expect(await r.refusedSubmits()).toBe(2);
  });

  it('an adapter whose CAPTCHA length is not known stops as layout_changed (not host_error) when the picture cannot be read, before any password', async () => {
    const noLength = {
      ...pnbAdapter,
      loginForm: (p: ParsedPage, c: ReturnType<typeof pnbAdapter.classify>) => {
        const f = pnbAdapter.loginForm(p, c);
        if (f?.captcha) f.captcha = { input: f.captcha.input, image: f.captcha.image };
        return f;
      },
    };
    const r = setup({ adapter: noLength, capture: 'NOT_FOUND' });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
    expect(r.fills()).toEqual([SEL_USER]);
    expect(await r.refusedSubmits()).toBe(0);
    expect(r.events.some((e) => e.type === 'needs_user' && e.kind === 'captcha')).toBe(false);
  });

  it('the person submitting the page during the on-page CAPTCHA wait is their own submit: the app types nothing more and counts it', async () => {
    const r = setup({ capture: 'NOT_FOUND' });
    void r.clock.sleep(10_000).then(() => r.fake.userClick('[id="VALIDATE_STU_CREDENTIALS1"]') && r.fake.userNavigate(PASSWORD_URL));
    await r.run();
    expect(r.fills()).toEqual([SEL_USER]);
    expect(r.events.some((e) => e.type === 'needs_user_cleared' && e.outcome === 'page_moved_on')).toBe(true);
    expect(await r.refusedSubmits()).toBe(1);
  });

  it('in "I type the login" nothing is typed, no CAPTCHA picture is copied and nothing is tapped', async () => {
    const r = setup({ mode: 'user_types' });
    r.fake.userType(SEL_USER, 'x');
    await r.run();
    expect(r.fills()).toEqual([]);
    expect(r.clicks()).toEqual([]);
    expect(r.plugin.calls.filter((c) => c.method === 'captureRect')).toEqual([]);
  });
});
