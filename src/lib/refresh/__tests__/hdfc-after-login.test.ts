/**
 * What HDFC's REAL sign-in page shows after Login, and how the app reads it.
 *
 * HDFC's submit handler (loginController in global.min.js) does not leave the page: it encrypts
 * the password, POSTs the form by fetch (mfaController.executeTransaction) and, when its server
 * accepts the password, draws the next step INTO THE SAME DOCUMENT: #bb-modal opens over the
 * sign-in form with the OTP channel choice ("Get an OTP using:", radios, Get OTP), then the OTP
 * entry (#otpValue, Submit). The Customer ID and password fields stay in the page under it.
 *
 * __fixtures__/hdfc/real/after-login-channel.html and after-login-otp.html are that page as
 * HDFC's own code drew it (hdfc_after_login_probe.py: load only, every request after load
 * aborted, nothing typed or submitted; HDFC's mfaChannelSelectionController.main and
 * mfaOTPController.main called with a synthetic challenge and placeholder contact details).
 *
 * v0.1.3 read that page as the sign-in form with every field already filled, which the engine
 * takes as the bank refusing the credentials: every HDFC login ended "The bank rejected the
 * username or password" after "Submit login", and the app blocked each login.
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import type { ParsedPage } from '../adapter';
import { adapterRig, fills } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import type { Answer } from '../testing/scenario';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();
jest.setTimeout(60_000);

const DIR = path.join(__dirname, '..', '__fixtures__', 'hdfc');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(DIR, 'real.json'), 'utf8')) as { pages: { file: string; url: string; title: string }[] };
const REAL = MANIFEST.pages.find((p) => p.file === 'real/login.html') as { file: string; url: string; title: string };
const LOGIN = fs.readFileSync(path.join(DIR, REAL.file), 'utf8');
const CHANNEL = fs.readFileSync(path.join(DIR, 'real', 'after-login-channel.html'), 'utf8');
const OTP_PAGE = fs.readFileSync(path.join(DIR, 'real', 'after-login-otp.html'), 'utf8');

/** What HDFC's u(false) does on the Customer ID field's focus: step 2 (the password) opens. */
const opened = (html: string) => html.replace(/class="login-step-2([^"]*?) slide-collapsed"/g, 'class="login-step-2$1"');
const STEP2 = opened(LOGIN);

const SEL_USER = 'input[aria-label="Enter Customer ID/User ID"]';
const SEL_PASS = 'input[aria-label="Enter Password"]';
const SEL_LOGIN = 'input#kc-login';
const SEL_BOTH = 'input[type="radio"][id="channel-BOTH"]';
const SEL_GET_OTP = '#bb-modal #mfa-get-otp-btn';
const SEL_OTP = '#bb-modal #otpValue';
const SEL_OTP_SUBMIT = '#bb-modal #otp-submit-btn';
const DASHBOARD = 'https://now.hdfc.bank.in/retail-app/dashboard';
const KEY = { step2: `${REAL.url}#step-2`, channel: `${REAL.url}#channel`, otp: `${REAL.url}#otp`, refused: `${REAL.url}#refused` };
const OPTIONS = { userWaitMs: 60_000 };
const CODE = '123456'; // the synthetic amount the HDFC no-digits guard allows

function parsed(html: string): ParsedPage {
  return { url: REAL.url, title: REAL.title, doc: new DOMParser().parseFromString(html, 'text/html') };
}

function target(mode: LoginMode, id = 'hdfc-real'): LoginTarget {
  return { id, bank: 'HDFC', label: 'HDFC - real page', loginMode: mode, accounts: [{ id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: false }] };
}

/**
 * The real sign-in page. Login does what HDFC's page does in place (same URL and document): with
 * `accepts` the OTP channel step opens over the form; without, the form comes back as it was
 * (HDFC replacing its sign-in markup with its server's answer).
 */
interface HostOpts {
  /** Extra pages by key, and what Login, Get OTP and Submit do (defaults: the accepted flow). */
  pages?: Record<string, string>;
  login?: Transition;
  getOtp?: Transition | null;
  otpSubmit?: Transition;
}

/** A real page with the copy in #bb-modal changed by `edit` (HDFC's script changing its step). */
function edited(html: string, edit: (doc: Document) => void): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  edit(doc);
  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

function host(clock: ConstructorParameters<typeof FakeHost>[0]['clock'], loginId: string, accepts: boolean, o: HostOpts = {}): FakeHost {
  const extra: Record<string, FakePage> = Object.fromEntries(Object.entries(o.pages ?? {}).map(([k, html]) => [`${REAL.url}#${k}`, { html, title: REAL.title }]));
  const pages: Record<string, FakePage> = {
    ...extra,
    [REAL.url]: { html: LOGIN, title: REAL.title },
    [KEY.step2]: { html: STEP2, title: REAL.title },
    [KEY.channel]: { html: CHANNEL, title: REAL.title },
    [KEY.otp]: { html: OTP_PAGE, title: REAL.title },
    [KEY.refused]: { html: STEP2, title: REAL.title },
    [DASHBOARD]: { html: '<html><body><nav data-role="main-nav"></nav></body></html>', title: 'NetBanking' },
  };
  const clicks: Record<string, Record<string, Transition>> = {
    [REAL.url]: {
      [SEL_LOGIN]: o.login ?? { morph: accepts ? KEY.channel : KEY.refused },
      ...(o.getOtp === null ? {} : { [SEL_GET_OTP]: o.getOtp ?? { morph: KEY.otp } }),
      [SEL_OTP_SUBMIT]: o.otpSubmit ?? { goto: DASHBOARD },
    },
  };
  return new FakeHost({
    pages,
    clicks,
    fills: { [REAL.url]: { [SEL_USER]: { morph: KEY.step2 } } },
    redirects: { [hdfcAdapter.loginUrl]: REAL.url },
    clock,
    secrets: fixedSecrets({ [loginId]: { username: 'SENTINEL-USER', password: 'SENTINEL-PASS' } }),
  });
}

function rig(mode: LoginMode, accepts: boolean, answers: Answer[] = [], o: HostOpts = {}) {
  const t = target(mode, `hdfc-${mode}-${accepts ? 'ok' : 'refused'}`);
  const r = adapterRig({ adapter: hdfcAdapter, host: (c) => host(c, t.id, accepts, o), logins: [t], answers, options: OPTIONS });
  return { r, t };
}

const at = (k: string) => `${REAL.url}#${k}`;
const refusedSubmits = async (r: ReturnType<typeof rig>['r'], id: string) => (await r.store.getLoginPolicy(id))?.loginAttempts?.refusedSubmits ?? 0;

describe("HDFC's real page after Login: the OTP step it draws over the sign-in form", () => {
  it('is read as a sign-in step (channel choice) and the OTP view, never as the filled sign-in form', () => {
    const channel = hdfcAdapter.classify(parsed(CHANNEL));
    expect(channel).toMatchObject({ view: 'login' });
    expect(channel.notice).toBeUndefined();
    // Nothing to fill there: the fields under HDFC's modal are not the page's form any more.
    expect(hdfcAdapter.loginForm(parsed(CHANNEL), channel)).toBeNull();
    const otp = hdfcAdapter.classify(parsed(OTP_PAGE));
    expect(otp).toMatchObject({ view: 'otp' });
    expect(otp.notice).toBeUndefined();
    expect(hdfcAdapter.otpForm(parsed(OTP_PAGE), otp)).toEqual({ input: SEL_OTP, submit: SEL_OTP_SUBMIT });
    // The sign-in form itself is unchanged.
    expect(hdfcAdapter.classify(parsed(STEP2)).view).toBe('login');
    expect(hdfcAdapter.loginForm(parsed(STEP2), hdfcAdapter.classify(parsed(STEP2)))).toMatchObject({ username: SEL_USER, password: SEL_PASS, submit: SEL_LOGIN });
  });

  it('auto: Login, then the second SMS option and Get OTP (as HDFC.py), the OTP from the prompt, Submit: logged in, not "rejected"', async () => {
    const { r, t } = rig('auto', true, [{ value: CODE }]);
    const start = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    // The OTP step is acted on when it shows, not after the engine's 30 s wait for a slow answer.
    expect(r.clock.now() - start).toBeLessThan(20_000);
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS, SEL_OTP]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP, SEL_OTP_SUBMIT]);
    expect(r.host.fieldValue(SEL_OTP)).toBe(CODE);
    // HDFC accepted the password (its OTP step showed): the app's count of refused submits is back to 0.
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it('autofill: the person taps Login; the app then taps the OTP steps and fills the OTP; Submit stays the person\'s', async () => {
    const { r } = rig('autofill', true, [{ value: CODE }]);
    const person: string[] = [];
    void r.clock.sleep(10_000).then(() => r.host.userClick(SEL_LOGIN) && person.push('Login'));
    void r.clock.sleep(40_000).then(() => r.host.userClick(SEL_OTP_SUBMIT) && person.push('Submit'));
    const summary = await r.run();
    expect(person).toEqual(['Login', 'Submit']);
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS, SEL_OTP]);
    // The app's own taps: never Login or Submit in autofill.
    expect(r.host.clicks()).toEqual([SEL_BOTH, SEL_GET_OTP]);
  });

  it('user_types: the OTP step is the person\'s too; the app taps and fills nothing', async () => {
    const { r } = rig('user_types', true);
    void r.clock.sleep(10_000).then(() => r.host.userClick(SEL_LOGIN));
    const summary = await r.run();
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
  });

  it('a refusal is still a refusal: Login brings the filled sign-in form back, the login is rejected and blocked', async () => {
    const { r, t } = rig('auto', false);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it('a refusal with its message showing is a refusal too; nothing is filled again', async () => {
    const refusedPage = STEP2.replace('<div id="login-errors" class="d-none"></div>', '<div id="login-errors"><div role="alert">Invalid Customer ID or Password</div></div>');
    expect(refusedPage).not.toBe(STEP2);
    const { r, t } = rig('auto', false, [], { pages: { msg: refusedPage }, login: { morph: at('msg') } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it('another HDFC dialog over the filled form (not one of its verification steps) is still read as a refusal: blocked, nothing filled again', async () => {
    const errorModal = edited(CHANNEL, (doc) => {
      for (const el of Array.from(doc.querySelectorAll('#bb-modal #mfa-get-otp-btn, #bb-modal input[type="radio"]'))) el.remove();
    });
    expect(hdfcAdapter.classify(parsed(errorModal))).toMatchObject({ view: 'login' });
    expect(hdfcAdapter.classify(parsed(errorModal)).passwordAccepted).toBeUndefined();
    const { r, t } = rig('auto', true, [], { pages: { err: errorModal }, login: { morph: at('err') } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it("the channel step with HDFC's 'no email ID registered ... invalid' warning showing is not a refusal", () => {
    const noEmail = edited(CHANNEL, (doc) => doc.querySelector('#bb-modal #no-email-warning')?.classList.remove('d-none'));
    expect(noEmail).toContain('registered email ID is invalid');
    const c = hdfcAdapter.classify(parsed(noEmail));
    expect(c).toMatchObject({ view: 'login', passwordAccepted: true });
    expect(c.notice).toBeUndefined();
  });

  it('the channel step alone proves HDFC accepted the password: a step that ends there leaves no refused submit', async () => {
    // Get OTP does nothing (HDFC slow or the request lost): the login step ends, but not as a refusal.
    const { r, t } = rig('auto', true, [], { getOtp: null });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).not.toBe('login=failed(login_rejected)');
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP]);
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it("HDFC's other verification steps (split SMS + email OTP) are the person's: a login step, nothing tapped or filled", async () => {
    const split = edited(CHANNEL, (doc) => {
      const modal = doc.querySelector('#bb-modal-body') as Element;
      modal.innerHTML = '<input id="smsOtp"><input id="emailOtp"><button id="split-otp-submit-btn">Submit</button>';
    });
    const c = hdfcAdapter.classify(parsed(split));
    expect(c).toMatchObject({ view: 'login', passwordAccepted: true });
    expect(hdfcAdapter.loginForm(parsed(split), c)).toBeNull();
    const { r } = rig('auto', true, [], { pages: { split }, login: { morph: at('split') } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_timeout)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
  });

  it("a wrong OTP: HDFC's 'You have entered incorrect OTP' is wrong_otp, submitted once only (otp_wrong, not a refusal)", async () => {
    const wrong = edited(OTP_PAGE, (doc) => doc.querySelector('#bb-modal #attemptsText')?.classList.remove('d-none'));
    expect(hdfcAdapter.classify(parsed(OTP_PAGE)).notice).toBeUndefined();
    expect(hdfcAdapter.classify(parsed(wrong))).toMatchObject({ view: 'otp', notice: 'wrong_otp' });
    const { r, t } = rig('auto', true, [{ value: CODE }, { value: CODE }], { pages: { wrong }, otpSubmit: { morph: at('wrong') } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(otp_wrong)');
    expect(r.host.clicks().filter((x) => x === SEL_OTP_SUBMIT)).toHaveLength(1);
    expect(r.prompter.requests.filter((q) => q.kind === 'otp')).toHaveLength(1);
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it("after HDFC accepted the password its sign-in form coming back (Cancel, the OTP expired) is not a refusal; nothing is filled again", async () => {
    const { r, t } = rig('auto', true, [{ value: CODE }], { otpSubmit: { morph: KEY.step2 } });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(otp_timeout)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS, SEL_OTP]);
    expect(r.host.clicks().filter((x) => x === SEL_LOGIN)).toHaveLength(1);
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it('autofill: a refusal after the person taps Login (its message showing) is a refusal; nothing is filled again', async () => {
    const refusedPage = STEP2.replace('<div id="login-errors" class="d-none"></div>', '<div id="login-errors"><div role="alert">Invalid Customer ID or Password</div></div>');
    const { r, t } = rig('autofill', false, [], { pages: { msg: refusedPage }, login: { morph: at('msg') } });
    void r.clock.sleep(10_000).then(() => r.host.userClick(SEL_LOGIN));
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });
});

/**
 * The real sequence after Get OTP (hdfc_otp_sequence_probe.py: HDFC's own handlers, the app's
 * native click and snapshot scripts, the server answer stubbed): HDFC empties and hides #bb-modal
 * and shows its loader while its server sends the OTP, so for that round trip the page shows the
 * filled sign-in form again; then the OTP entry opens in #bb-modal.
 */
const LOADING = fs.readFileSync(path.join(DIR, 'real', 'after-get-otp-loading.html'), 'utf8');
const ENTRY = fs.readFileSync(path.join(DIR, 'real', 'after-get-otp-entry.html'), 'utf8');
const SERVER_MS = 1500;

describe("HDFC's real sequence: its loader over the sign-in form while its server answers", () => {
  /**
   * Login and Get OTP each show HDFC's loader over the (emptied, hidden) modal for SERVER_MS, then
   * the next step: the channel choice after Login, the OTP entry after Get OTP, the dashboard (a
   * navigation) after the OTP Submit. `refuse`: Login is answered with the refused form instead,
   * the loader still showing when `stuckLoader`.
   */
  const MSG = '<div id="login-errors"><div role="alert">Invalid Customer ID or Password</div></div>';
  const REFUSED = STEP2.replace('<div id="login-errors" class="d-none"></div>', MSG);
  const REFUSED_UNDER_LOADER = LOADING.replace('<div id="login-errors" class="d-none"></div>', MSG);

  function sequenceRig(mode: LoginMode, answers: Answer[], o: { lagMs?: number; loginTo?: string; getOtpTo?: string | null } = {}) {
    const t = target(mode, `hdfc-seq-${mode}`);
    const r = adapterRig({
      adapter: hdfcAdapter,
      host: (c) => {
        // HDFC's script: the loader at once (or after lagMs: its handler first encrypts the request,
        // so the old step still shows for a moment after the tap), the answer after SERVER_MS.
        const answer = (to: string): Transition => ({
          decide: () => {
            if (o.lagMs) void c.sleep(o.lagMs).then(() => h.pageMorph(at('loading')));
            if (to !== 'none') void c.sleep(SERVER_MS + (o.lagMs ?? 0)).then(() => (to === 'dashboard' ? h.userNavigate(DASHBOARD) : h.pageMorph(at(to))));
            return o.lagMs ? null : { morph: at('loading') };
          },
        });
        const h = host(c, t.id, true, {
          pages: { loading: LOADING, entry: ENTRY, channel: CHANNEL, refused: REFUSED, refusedLoading: REFUSED_UNDER_LOADER },
          login: answer(o.loginTo ?? 'channel'),
          getOtp: answer(o.getOtpTo ?? 'entry'),
          otpSubmit: answer('dashboard'),
        });
        return h;
      },
      logins: [t],
      answers,
      options: OPTIONS,
    });
    const asked: number[] = [];
    const start = r.clock.now();
    const request = r.prompter.request.bind(r.prompter);
    r.prompter.request = (req, signal) => {
      asked.push(r.clock.now() - start);
      return request(req, signal);
    };
    return { r, t, asked, start };
  }

  it('the loader page is not a form to fill; the entry is the OTP view', () => {
    expect(LOADING).toContain('<div id="bb-modal" aria-modal="true" hidden="">');
    const busy = hdfcAdapter.classify(parsed(LOADING));
    expect(busy.view).toBe('login');
    expect(busy.notice).toBeUndefined();
    expect(hdfcAdapter.loginForm(parsed(LOADING), busy)).toBeNull();
    expect(hdfcAdapter.classify(parsed(ENTRY))).toMatchObject({ view: 'otp', passwordAccepted: true });
  });

  it('auto: waits out each loader, asks for the OTP as soon as the entry shows, fills it, taps Submit once, logs in', async () => {
    const { r, t, asked } = sequenceRig('auto', [{ value: CODE, afterMs: 500 }]);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS, SEL_OTP]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP, SEL_OTP_SUBMIT]);
    expect(r.host.fieldValue(SEL_OTP)).toBe(CODE);
    expect(asked).toHaveLength(1);
    // Login and Get OTP each take SERVER_MS at HDFC; the prompt follows the entry within about a second.
    expect(asked[0]).toBeLessThan(2 * SERVER_MS + 2_500);
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it('auto, the step still showing for a moment after each tap: the same, and the person is never asked to log in on the page', async () => {
    const { r, asked } = sequenceRig('auto', [{ value: CODE, afterMs: 500 }], { lagMs: 400 });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP, SEL_OTP_SUBMIT]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeLessThan(2 * (SERVER_MS + 400) + 2_500);
    const loginAsks = r.events.filter((e) => e.type === 'needs_user' && (e as { kind: string }).kind === 'login');
    expect(loginAsks).toEqual([]);
  });

  it('auto: after the OTP Submit HDFC navigates away from its loader; the app does not wait out a loader that is gone', async () => {
    const { r } = sequenceRig('auto', [{ value: CODE, afterMs: 500 }]);
    let submittedAt = 0;
    const click = r.host.click.bind(r.host);
    r.host.click = async (selector, guard, signal) => {
      if (selector === SEL_OTP_SUBMIT) submittedAt = r.clock.now();
      return click(selector, guard, signal);
    };
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    const loginStep = summary.steps[0] as { finishedAt?: number };
    expect(typeof loginStep.finishedAt).toBe('number');
    expect((loginStep.finishedAt as number) - submittedAt).toBeLessThan(SERVER_MS + 5_000);
  });

  it.each([
    ['the refused form after the loader', 'refused'],
    ['the refusal drawn with the loader still showing', 'refusedLoading'],
  ])('auto: %s is never a reason to type or tap again; the try stays counted', async (_name, loginTo) => {
    const { r, t } = sequenceRig('auto', [], { loginTo });
    const summary = await r.run();
    const code = stepCodes(summary)[0];
    expect(loginTo === 'refused' ? code === 'login=failed(login_rejected)' : ['login=failed(login_rejected)', 'login=failed(layout_changed)'].includes(code)).toBe(true);
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it('auto: a loader that never goes ends the step, bounded, with nothing typed or tapped again', async () => {
    const { r, t, start } = sequenceRig('auto', [], { loginTo: 'none' });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN]);
    expect(r.clock.now() - start).toBeLessThan(5 * 60_000);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it('auto: Get OTP never answered ends the step, bounded, not as a refusal; the accepted password is not counted', async () => {
    const { r, t, start } = sequenceRig('auto', [], { getOtpTo: 'none', lagMs: 400 });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(layout_changed)');
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP]);
    expect(r.clock.now() - start).toBeLessThan(5 * 60_000);
    expect(await refusedSubmits(r, t.id)).toBe(0);
  });

  it('autofill: the person taps Login and HDFC refuses after its loader: a refusal, nothing filled again', async () => {
    const { r, t } = sequenceRig('autofill', [], { loginTo: 'refused' });
    void r.clock.sleep(10_000).then(() => r.host.userClick(SEL_LOGIN));
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(login_rejected)');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([]);
    expect(await refusedSubmits(r, t.id)).toBe(1);
  });

  it('auto: an OTP kupraki types on the page and submits there is handled: the app waits out the loader and is logged in', async () => {
    const { r, asked } = sequenceRig('auto', [
      {
        afterMs: 3_000,
        onPage: () => {
          r.host.userType(SEL_OTP, CODE);
          r.host.userClick(SEL_OTP_SUBMIT);
        },
      },
    ]);
    const summary = await r.run();
    expect(asked).toHaveLength(1);
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS]);
    expect(r.host.clicks()).toEqual([SEL_LOGIN, SEL_BOTH, SEL_GET_OTP]);
  });

  it('autofill: the person taps Login; the app waits out the loaders, taps the OTP steps, fills the OTP; Submit is the person\'s', async () => {
    const { r } = sequenceRig('autofill', [{ value: CODE, afterMs: 500 }]);
    void r.clock.sleep(10_000).then(() => r.host.userClick(SEL_LOGIN));
    void r.clock.sleep(30_000).then(() => r.host.userClick(SEL_OTP_SUBMIT));
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(fills(r.host)).toEqual([SEL_USER, SEL_PASS, SEL_OTP]);
    expect(r.host.clicks()).toEqual([SEL_BOTH, SEL_GET_OTP]);
  });
});

describe("HDFC's messages: only one that is showing, and each on its own", () => {
  const page = (body: string) => parsed(`<html><body>${LOGIN.slice(LOGIN.indexOf('<form'), LOGIN.indexOf('</form>') + 7)}${body}</body></html>`);
  it('a refusal in one showing alert is bad_credentials', () => {
    expect(hdfcAdapter.classify(page('<div role="alert">Invalid Customer ID or Password</div>')).notice).toBe('bad_credentials');
  });
  it("a refusal hidden by HDFC's d-none, or words from two alerts, is not", () => {
    expect(hdfcAdapter.classify(page('<div class="d-none"><div role="alert">Invalid Customer ID or Password</div></div>')).notice).toBeUndefined();
    expect(hdfcAdapter.classify(page('<div role="alert">Your email ID is invalid</div><div role="alert">Please enter your Customer ID</div>')).notice).toBeUndefined();
  });
  it('a lock statement is still locked', () => {
    expect(hdfcAdapter.classify(page('<div role="alert">Your Customer ID has been locked</div>')).notice).toBe('locked');
  });
});
