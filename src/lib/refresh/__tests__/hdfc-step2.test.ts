/**
 * HDFC's two-step sign-in on its REAL public page (__fixtures__/hdfc/real/login.html, scripts
 * stripped) with HDFC's own CSS rules for the step (global.min.css, public):
 *
 *   .slide-grid{display:grid;grid-template-rows:1fr;transition:...;opacity:1}
 *   .slide-grid.slide-collapsed{grid-template-rows:0fr;opacity:0}
 *   .slide-grid>*{overflow:hidden}
 *
 * The password sits in #password-slide-wrapper.slide-grid.slide-collapsed. HDFC's page script
 * (loginController in global.min.js) removes slide-collapsed from every .login-step-2 when the
 * Customer ID field gets focus, and again on submit. The v0.1.2 phone run failed every HDFC
 * login at "Fill password" with host_error: the native fill refused the undrawn password
 * (NOT_ACTIONABLE) and the engine counted a password submit for it.
 *
 * NativeActHost stands in for the phone: it judges each fill and click target with the native
 * ACTIONABLE rule (computed display, visibility and opacity of the target and its ancestors) on
 * the page WITH the CSS, in a live jsdom document, and refuses as the Capacitor host does. The
 * page's focus reaction is modelled by a fill transition: filling the Customer ID field opens
 * step 2 (a morph to the same page with slide-collapsed removed), as the phone's fill now does by
 * delivering the focus event (ScriptBuilder.FOCUS). No browser, no network (blockNetwork).
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import { pnbAdapter } from '../adapters/pnb';
import { isActionable, isTargetActionable } from '../dom';
import { PageChangedError, TargetRefusedError, type ActGuard } from '../host';
import type { SecretRef } from '../secrets';
import { adapterRig, fills } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { pnbHost, pnbLogin, SEL as PNB_SEL } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();
// The real page is 80 KB and every read parses it; under a full parallel run that takes seconds.
jest.setTimeout(30_000);

const DIR = path.join(__dirname, '..', '__fixtures__', 'hdfc');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(DIR, 'real.json'), 'utf8')) as { pages: { file: string; url: string; title: string }[] };
const REAL = MANIFEST.pages.find((p) => p.file === 'real/login.html') as { file: string; url: string; title: string };
const RAW = fs.readFileSync(path.join(DIR, REAL.file), 'utf8');

/** HDFC's own rules for the step (global.min.css on now.hdfc.bank.in). */
const HDFC_STEP_CSS =
  '.slide-grid{display:grid;grid-template-rows:1fr;transition:grid-template-rows .35s ease,opacity .35s ease;opacity:1}' +
  '.slide-grid.slide-collapsed{grid-template-rows:0fr;opacity:0}.slide-grid>*{overflow:hidden}';
const withCss = (html: string) => html.replace('</head>', `<style>${HDFC_STEP_CSS}</style></head>`);
/** What HDFC's u(false) does on focus: every .login-step-2 loses slide-collapsed. */
const opened = (html: string) => html.replace(/class="login-step-2([^"]*?) slide-collapsed"/g, 'class="login-step-2$1"');

const STEP1 = withCss(RAW);
const STEP2 = opened(STEP1);
const OPEN_KEY = `${REAL.url}#step-2-open`;

const SEL_USER = 'input[aria-label="Enter Customer ID/User ID"]';
const SEL_PASS = 'input[aria-label="Enter Password"]';
const SEL_LOGIN = 'input#kc-login';
const OPTIONS = { userWaitMs: 20_000 };

function liveDoc(html: string): { doc: Document; done: () => void } {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument as Document;
  doc.open();
  doc.write(html);
  doc.close();
  return { doc, done: () => frame.remove() };
}

/** The native ACTIONABLE rule (ScriptBuilder.java) without the layout box jsdom cannot compute. */
function nativeAct(html: string, selector: string): 'ok' | 'NOT_FOUND' | 'NOT_ACTIONABLE' {
  const { doc, done } = liveDoc(html);
  try {
    const el = doc.querySelector(selector);
    if (!el) return 'NOT_FOUND';
    if ((el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[inert]')) return 'NOT_ACTIONABLE';
    const win = doc.defaultView as Window;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const s = win.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || parseFloat(s.opacity) === 0) return 'NOT_ACTIONABLE';
    }
    return 'ok';
  } finally {
    done();
  }
}

/** The phone: refuses a target the real layout does not draw, before typing or clicking. */
class NativeActHost extends FakeHost {
  /** Whether step 2 was open at each password fill the host accepted. */
  readonly passwordFilledOpen: boolean[] = [];
  private async html(): Promise<string> {
    const s = await FakeHost.prototype.snapshot.call(this);
    this.log.pop();
    return s.html;
  }
  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    const html = await this.html();
    const verdict = nativeAct(html, selector);
    if (verdict !== 'ok') throw new TargetRefusedError(verdict);
    await super.fill(selector, value, guard, signal);
    if (selector === SEL_PASS) this.passwordFilledOpen.push(!/id="password-slide-wrapper"[^>]*slide-collapsed|slide-collapsed[^"]*" id="password-slide-wrapper"/.test(html));
  }
  async click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    const verdict = nativeAct(await this.html(), selector);
    if (verdict !== 'ok') throw new TargetRefusedError(verdict);
    return super.click(selector, guard, signal);
  }
}

function target(mode: LoginMode, id = 'hdfc-real'): LoginTarget {
  return { id, bank: 'HDFC', label: 'HDFC - real page', loginMode: mode, accounts: [{ id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: false }] };
}

function hdfcHost(
  clock: ConstructorParameters<typeof FakeHost>[0]['clock'],
  loginId: string,
  o: { opensOnFill?: boolean; step1?: string; Host?: typeof FakeHost } = {},
): FakeHost {
  const pages: Record<string, FakePage> = { [REAL.url]: { html: o.step1 ?? STEP1, title: REAL.title }, [OPEN_KEY]: { html: STEP2, title: REAL.title } };
  const onFill: Record<string, Record<string, Transition>> = o.opensOnFill === false ? {} : { [REAL.url]: { [SEL_USER]: { morph: OPEN_KEY } } };
  const Host = o.Host ?? NativeActHost;
  return new Host({
    pages,
    fills: onFill,
    redirects: { [hdfcAdapter.loginUrl]: REAL.url },
    clock,
    secrets: fixedSecrets({ [loginId]: { username: 'SENTINEL-USER', password: 'SENTINEL-PASS' } }),
  } as ConstructorParameters<typeof FakeHost>[0]);
}

const refused = async (r: { store: { getLoginPolicy(id: string): Promise<{ loginAttempts?: { refusedSubmits: number } } | null> } }, id: string) =>
  (await r.store.getLoginPolicy(id))?.loginAttempts?.refusedSubmits ?? 0;

describe('HDFC two-step sign-in on the real page: step 2 opens before the password', () => {
  it('the real page with HDFC CSS: the password is not drawn until step 2 opens; the user ID and Login are', () => {
    expect(nativeAct(STEP1, SEL_USER)).toBe('ok');
    expect(nativeAct(STEP1, SEL_LOGIN)).toBe('ok');
    expect(nativeAct(STEP1, SEL_PASS)).toBe('NOT_ACTIONABLE');
    expect(nativeAct(STEP2, SEL_PASS)).toBe('ok');
  });

  it('autofill: Customer ID, then (step 2 open) the password; Login is left to the person', async () => {
    const t = target('autofill');
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, t.id), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect((r.host as NativeActHost).passwordFilledOpen).toEqual([true]);
    expect(r.host.clicks()).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
  });

  it('auto: the same, then the app taps Login once', async () => {
    const t = target('auto');
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, t.id), logins: [t], options: OPTIONS });
    await r.run();
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect((r.host as NativeActHost).passwordFilledOpen).toEqual([true]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
  });

  it('user_types: nothing is filled or tapped', async () => {
    const t = target('user_types');
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, t.id), logins: [t], options: OPTIONS });
    const summary = await r.run();
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
  });

  it('step 2 never opens: layout_changed, the password is never typed or counted, and Login is never tapped', async () => {
    for (const mode of ['autofill', 'auto'] as const) {
      const t = target(mode, `hdfc-${mode}`);
      const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, t.id, { opensOnFill: false }), logins: [t], options: OPTIONS });
      const summary = await r.run();
      expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
      expect(fills(r.host)).toEqual([SEL_USER]);
      expect(r.host.clicks()).toEqual([]);
      expect(await refused(r, t.id)).toBe(0);
    }
  });
});

describe('the engine pre-check refuses a target that is not drawn, as native does', () => {
  it('computed style on a live document: an opacity-0 ancestor (HDFC step 1) is not a target; markup-only isActionable is unchanged', () => {
    const { doc, done } = liveDoc(STEP1);
    try {
      expect(isTargetActionable(doc.querySelector(SEL_USER) as Element)).toBe(true);
      expect(isTargetActionable(doc.querySelector(SEL_PASS) as Element)).toBe(false);
      // Adapters still see the field as present: a prompt that is fading in still counts for them.
      expect(isActionable(doc.querySelector(SEL_PASS) as Element)).toBe(true);
      for (const w of Array.from(doc.querySelectorAll('.login-step-2'))) w.classList.remove('slide-collapsed');
      expect(isTargetActionable(doc.querySelector(SEL_PASS) as Element)).toBe(true);
    } finally {
      done();
    }
  });

  it('on a parsed snapshot (no CSS): an inline opacity 0 or visibility hidden/collapse ancestor is not a target', () => {
    const doc = new DOMParser().parseFromString(
      '<div style="opacity: 0"><input id="a"></div><div style="opacity:0.0"><input id="b"></div><div style="visibility:collapse"><input id="c"></div>' +
        '<div style="opacity:0.5"><input id="d"></div><input id="e">',
      'text/html',
    );
    const at = (id: string) => isTargetActionable(doc.getElementById(id) as Element);
    expect([at('a'), at('b'), at('c'), at('d'), at('e')]).toEqual([false, false, false, true, true]);
  });

  it('a password whose step shows an inline opacity 0: layout_changed before the host is asked, nothing counted', async () => {
    const step1 = opened(RAW).replace('id="passwordGrp"', 'id="passwordGrp" style="opacity:0"');
    const t = target('auto');
    const asked: string[] = [];
    const r = adapterRig({
      adapter: hdfcAdapter,
      host: (c) => {
        const h = hdfcHost(c, t.id, { step1, opensOnFill: false, Host: FakeHost });
        const fill = h.fill.bind(h);
        h.fill = async (selector, value, guard, signal) => {
          asked.push(selector);
          return fill(selector, value, guard, signal);
        };
        return h;
      },
      logins: [t],
      options: OPTIONS,
    });
    const summary = await r.run();
    expect(asked).toEqual([SEL_USER]);
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
    expect(fills(r.host)).toEqual([SEL_USER]);
    expect(await refused(r, t.id)).toBe(0);
  });
});

/** Refuses one fill or click of `selector` the way the phone's host reports a native refusal. */
class RefusesOnce extends FakeHost {
  refusals: Array<{ op: 'fill' | 'click'; selector: string; error: () => Error }> = [];
  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    const i = this.refusals.findIndex((x) => x.op === 'fill' && x.selector === selector);
    if (i >= 0) throw this.refusals.splice(i, 1)[0].error();
    return super.fill(selector, value, guard, signal);
  }
  async click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    const i = this.refusals.findIndex((x) => x.op === 'click' && x.selector === selector);
    if (i >= 0) throw this.refusals.splice(i, 1)[0].error();
    return super.click(selector, guard, signal);
  }
}

describe('a native refusal before anything was typed is layout_changed and not a password submit', () => {
  const run = async (mode: LoginMode, refusal: RefusesOnce['refusals'][number]) => {
    const t = target(mode, `hdfc-${mode}-${refusal.op}`);
    const r = adapterRig({
      adapter: hdfcAdapter,
      host: (c) => {
        const h = hdfcHost(c, t.id, { step1: STEP2, opensOnFill: false, Host: RefusesOnce }) as RefusesOnce;
        h.refusals.push(refusal);
        return h;
      },
      logins: [t],
      options: OPTIONS,
    });
    const written: number[] = [];
    const set = r.store.setLoginPolicy.bind(r.store);
    r.store.setLoginPolicy = async (p) => {
      if (p.bankLoginId === t.id && p.loginAttempts) written.push(p.loginAttempts.refusedSubmits);
      return set(p);
    };
    const summary = await r.run();
    return { r, code: stepCodes(summary)[0], refused: await refused(r, t.id), written };
  };

  it('NOT_ACTIONABLE on the password fill: layout_changed, the counted submit is taken back', async () => {
    const { r, code, refused: n, written } = await run('auto', { op: 'fill', selector: SEL_PASS, error: () => new TargetRefusedError('NOT_ACTIONABLE') });
    expect(code).toBe('login=failed(layout_changed)');
    // Counted (written) before the host was asked, then taken back; never above one.
    expect(written.slice(-2)).toEqual([1, 0]);
    expect(Math.max(...written)).toBe(1);
    expect(n).toBe(0);
    expect(r.host.clicks()).toEqual([]);
  });

  it('NOT_FOUND on the Customer ID fill: layout_changed, nothing counted', async () => {
    const { code, refused: n } = await run('autofill', { op: 'fill', selector: SEL_USER, error: () => new TargetRefusedError('NOT_FOUND') });
    expect(code).toBe('login=failed(layout_changed)');
    expect(n).toBe(0);
  });

  it('a refusal AFTER the password was typed (Login refused) still counts the submit', async () => {
    const { r, code, refused: n } = await run('auto', { op: 'click', selector: SEL_LOGIN, error: () => new TargetRefusedError('NOT_ACTIONABLE') });
    expect(code).toBe('login=failed(layout_changed)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(n).toBe(1);
  });

  it('PAGE_CHANGED on the password fill keeps the count (native also reports a result lost after typing that way) and stops', async () => {
    const { r, code, refused: n } = await run('auto', { op: 'fill', selector: SEL_PASS, error: () => new PageChangedError() });
    // The sign-in page's always-present session-alert wrapper matches the blockers: the engine stops, untried again.
    expect(code).toBe('login=failed(layout_changed)');
    expect(fills(r.host)).toEqual([SEL_USER]);
    expect(r.host.clicks()).toEqual([]);
    expect(n).toBe(1);
  });
});

describe('PNB through the shared refusal mapping', () => {
  // A CAPTCHA picture the host cannot find now hands the CAPTCHA to the person on the bank page
  // (kupraki's choice; see pnb-real-password-page.test.ts): nobody types it here, so the login times
  // out, still with no password typed or counted.
  it('a CAPTCHA image the host cannot find (NOT_FOUND) goes to the bank page, with no password typed or counted', async () => {
    const login = pnbLogin('pnb-1', { loginMode: 'auto' });
    const r = adapterRig({
      adapter: pnbAdapter,
      host: (c) => {
        const h = pnbHost(c, {}, [login.id]);
        h.captureRect = async () => {
          throw new TargetRefusedError('NOT_FOUND');
        };
        return h;
      },
      logins: [login],
      answers: [{ value: SENTINEL.captcha }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(captcha_timeout)');
    expect(r.events.some((e) => e.type === 'needs_user' && e.kind === 'captcha' && e.inApp === false)).toBe(true);
    expect(r.host.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === PNB_SEL.password)).toEqual([]);
    expect(await refused(r, login.id)).toBe(0);
  });
});
