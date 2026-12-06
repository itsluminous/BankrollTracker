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
function host(clock: ConstructorParameters<typeof FakeHost>[0]['clock'], loginId: string, accepts: boolean): FakeHost {
  const pages: Record<string, FakePage> = {
    [REAL.url]: { html: LOGIN, title: REAL.title },
    [KEY.step2]: { html: STEP2, title: REAL.title },
    [KEY.channel]: { html: CHANNEL, title: REAL.title },
    [KEY.otp]: { html: OTP_PAGE, title: REAL.title },
    [KEY.refused]: { html: STEP2, title: REAL.title },
    [DASHBOARD]: { html: '<html><body><nav data-role="main-nav"></nav></body></html>', title: 'NetBanking' },
  };
  const clicks: Record<string, Record<string, Transition>> = {
    [REAL.url]: {
      [SEL_LOGIN]: { morph: accepts ? KEY.channel : KEY.refused },
      [SEL_GET_OTP]: { morph: KEY.otp },
      [SEL_OTP_SUBMIT]: { goto: DASHBOARD },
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

function rig(mode: LoginMode, accepts: boolean, answers: Answer[] = []) {
  const t = target(mode, `hdfc-${mode}-${accepts ? 'ok' : 'refused'}`);
  const r = adapterRig({ adapter: hdfcAdapter, host: (c) => host(c, t.id, accepts), logins: [t], answers, options: OPTIONS });
  return { r, t };
}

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

  it("another HDFC dialog over the filled form (not its OTP step) is still read as before: refused, never filled again", async () => {
    // HDFC's general error dialog drawn into #bb-modal, as its script does (the OTP channel step's markup swapped out).
    const doc = new DOMParser().parseFromString(CHANNEL, 'text/html');
    for (const el of Array.from(doc.querySelectorAll('#bb-modal #mfa-get-otp-btn, #bb-modal input[type="radio"]'))) el.remove();
    const errorModal = doc.documentElement.outerHTML;
    expect(hdfcAdapter.classify(parsed(errorModal)).view).toBe('login');
    expect(hdfcAdapter.loginForm(parsed(errorModal), hdfcAdapter.classify(parsed(errorModal)))).not.toBeNull();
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
