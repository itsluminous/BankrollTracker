/**
 * Engine: a login spread over several pages (a User ID page, then a password
 * page with the CAPTCHA in the form), as PNB does. The bank here is a
 * synthetic one defined in this file; nothing contacts a real site.
 */
import type { BankAdapter, LoginForm, ParsedPage } from '../adapter';
import type { FakeClock } from '../clock';
import type { Classification, LoginTarget, PageNotice } from '../types';
import { adapterRig, fills } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { SENTINEL, tapWhenFilled } from '../testing/scenario';

blockNetwork();

const T = 'https://two.example';

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const uidPage = page('<form id="uid-form"><input id="uid"><button id="uid-go">Continue</button></form>');
const passPage = (captcha: boolean, notice?: PageNotice) =>
  page(
    `${notice ? `<p data-notice="${notice}">x</p>` : ''}<form id="pw-form"><input id="pw" type="password">` +
      `${captcha ? '<img id="cap-img"><input id="cap">' : ''}<button id="pw-go">Log In</button></form>`,
  );

function twoStepAdapter(loginPath = '/login'): BankAdapter {
  return {
    bank: 'TWOSTEP',
    displayName: 'Two Step Bank',
    origins: [T],
    loginUrl: `${T}${loginPath}`,
    layouts: ['desktop'],
    views: ['login', 'home', 'security_prompt', 'unknown'],
    maxLoginMode: 'auto',
    blockers: [],
    classify(p: ParsedPage): Classification {
      const raw = p.doc.querySelector('[data-notice]')?.getAttribute('data-notice') as PageNotice | null;
      const view = p.doc.querySelector('#uid-form, #pw-form, #empty-form, #both-form') ? 'login' : p.doc.querySelector('nav#main') ? 'home' : 'unknown';
      return { view, layout: 'desktop', ...(raw ? { notice: raw } : {}) };
    },
    urlState: (url) => (new URL(url).pathname.startsWith('/app/') ? 'post_login' : 'pre_login'),
    next(_g, _p, c) {
      if (c.view === 'login') return { type: 'needs_user', kind: 'login' };
      if (c.view === 'home') return { type: 'ready' };
      return { type: 'blocked', reason: 'unknown_page' };
    },
    recoverUrl: () => null,
    loginForm(p: ParsedPage): LoginForm | null {
      if (p.doc.querySelector('#uid-form')) return { username: '#uid', submit: '#uid-go' } as LoginForm;
      if (p.doc.querySelector('#empty-form')) return { submit: '#empty-go' } as LoginForm;
      if (p.doc.querySelector('#both-form')) return { username: '#uid', password: '#pw', submit: '#both-go', captcha: { input: '#cap', image: '#cap-img' } };
      if (!p.doc.querySelector('#pw-form')) return null;
      const form = { password: '#pw', submit: '#pw-go' } as LoginForm;
      if (p.doc.querySelector('#cap')) form.captcha = { input: '#cap', image: '#cap-img' };
      return form;
    },
    otpForm: () => null,
    captchaForm: () => null,
    extractAccounts: () => [],
    extractFds: () => [],
  };
}

interface Opts {
  captcha?: boolean;
  username?: string;
  password?: string;
}

function twoStepHost(clock: FakeClock, o: Opts = {}): FakeHost {
  const captcha = o.captcha ?? true;
  return new FakeHost({
    clock,
    pages: {
      [`${T}/login`]: { html: uidPage },
      [`${T}/login?again=1`]: { html: uidPage },
      [`${T}/login/pass`]: { html: passPage(captcha) },
      [`${T}/login/pass?e=captcha`]: { html: passPage(captcha, 'wrong_captcha') },
      [`${T}/login/pass?e=creds`]: { html: passPage(captcha, 'bad_credentials') },
      [`${T}/login/empty`]: { html: page('<form id="empty-form"><button id="empty-go">Go</button></form>') },
      [`${T}/login/both`]: { html: page('<form id="both-form"><input id="uid"><input id="pw" type="password"><img id="cap-img"><input id="cap"><button id="both-go">Go</button></form>') },
      [`${T}/app/home`]: { html: page('<nav id="main">Home</nav>') },
    },
    clicks: {
      [`${T}/login`]: { '#uid-go': { decide: (f) => ({ goto: f.get('#uid') === SENTINEL.username ? `${T}/login/pass` : `${T}/login?again=1` }) } },
      [`${T}/login?again=1`]: { '#uid-go': { goto: `${T}/login?again=1` } },
      [`${T}/login/both`]: {
        '#both-go': {
          decide: (f) =>
            f.get('#uid') === SENTINEL.username && f.get('#pw') === SENTINEL.password && ['Q7XK', 'R8YL'].includes(f.get('#cap') ?? '')
              ? { goto: `${T}/app/home` }
              : { goto: `${T}/login/both` },
        },
      },
      ...Object.fromEntries(
        ['', '?e=captcha', '?e=creds'].map((q) => [
          `${T}/login/pass${q}`,
          {
            '#pw-go': {
              decide: (f: ReadonlyMap<string, string>) => {
                if (f.get('#pw') !== SENTINEL.password) return { goto: `${T}/login/pass?e=creds` };
                if (captcha && f.get('#cap') !== SENTINEL.captcha) return { goto: `${T}/login/pass?e=captcha` };
                return { goto: `${T}/app/home` };
              },
            },
          },
        ]),
      ),
    },
    secrets: fixedSecrets({ 'two-1': { username: o.username ?? SENTINEL.username, password: o.password ?? SENTINEL.password } }),
  });
}

const login = (mode: LoginTarget['loginMode'] = 'auto'): LoginTarget => ({ id: 'two-1', bank: 'TWOSTEP', label: 'Two Step', loginMode: mode, accounts: [] });

describe('RefreshEngine: login over several pages', () => {
  it('auto: fills the User ID page and submits, then fills password and CAPTCHA and submits once', async () => {
    const r = adapterRig({ adapter: twoStepAdapter(), host: (c) => twoStepHost(c), logins: [login()], answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done']);
    expect(fills(r.host)).toEqual(['#uid', '#pw', '#cap']);
    expect(r.host.clicks()).toEqual(['#uid-go', '#pw-go']);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['captcha']);
    expect(r.host.currentUrl).toBe(`${T}/app/home`);
  });

  it('autofill: fills each page and leaves every tap to the user', async () => {
    const r = adapterRig({ adapter: twoStepAdapter(), host: (c) => twoStepHost(c, { captcha: false }), logins: [login('autofill')] });
    tapWhenFilled(r.clock, r.host, ['#uid-go', '#pw-go']);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done']);
    expect(fills(r.host)).toEqual(['#uid', '#pw']);
    expect(r.host.clicks()).toEqual([]);
  });

  it('the User ID page shown again after its submit is a rejection, and nothing is filled twice', async () => {
    const r = adapterRig({ adapter: twoStepAdapter(), host: (c) => twoStepHost(c, { username: 'WRONG-USER' }), logins: [login()] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_rejected)']);
    expect(fills(r.host)).toEqual(['#uid']);
    expect(r.host.clicks()).toEqual(['#uid-go']);
  });

  it('a bad-credentials notice on the password page is a rejection', async () => {
    const r = adapterRig({
      adapter: twoStepAdapter(),
      host: (c) => twoStepHost(c, { password: 'WRONG-PASS' }),
      logins: [login()],
      answers: [{ value: SENTINEL.captcha }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(login_rejected)']);
    expect(fills(r.host)).toEqual(['#uid', '#pw', '#cap']);
    expect(r.host.clicks()).toEqual(['#uid-go', '#pw-go']);
  });

  it('a wrong CAPTCHA on the password page asks again, refilling only that page', async () => {
    const r = adapterRig({
      adapter: twoStepAdapter(),
      host: (c) => twoStepHost(c),
      logins: [login()],
      answers: [{ value: 'AAAA' }, { value: SENTINEL.captcha }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done']);
    expect(fills(r.host)).toEqual(['#uid', '#pw', '#cap', '#pw', '#cap']);
    expect(r.prompter.requests.map((q) => q.attempt)).toEqual([1, 2]);
  });

  it('three wrong CAPTCHAs in one window fail the step as captcha_wrong', async () => {
    const r = adapterRig({
      adapter: twoStepAdapter(),
      host: (c) => twoStepHost(c),
      logins: [login()],
      answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(captcha_wrong)']);
    expect(r.prompter.requests).toHaveLength(3);
    expect(fills(r.host).filter((s) => s === '#uid')).toHaveLength(1);
  });

  it('a login form with neither a username nor a password field is layout_changed', async () => {
    const r = adapterRig({ adapter: twoStepAdapter('/login/empty'), host: (c) => twoStepHost(c), logins: [login()] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(layout_changed)']);
    expect(r.host.log.some((a) => a.op === 'fill' || a.op === 'click')).toBe(false);
  });

  it('never lets a credential or code reach events, the store, the sink or the action log', async () => {
    const r = adapterRig({ adapter: twoStepAdapter(), host: (c) => twoStepHost(c), logins: [login()], answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    const all = JSON.stringify([r.events, r.store.dump(), r.sink.saves, r.host.log, summary]);
    for (const v of [SENTINEL.username, SENTINEL.password, SENTINEL.captcha]) expect(all).not.toContain(v);
  });
});

describe('RefreshEngine: a combined login form (review round 1, R8)', () => {
  it('a page that reloads after username and password but before the CAPTCHA is filled again, not taken as a refusal', async () => {
    let reloaded = false;
    const r = adapterRig({
      adapter: twoStepAdapter('/login/both'),
      host: (c) => twoStepHost(c),
      logins: [login()],
      answers: [{ value: SENTINEL.captcha }, { value: 'R8YL' }],
    });
    r.host.onSnapshot = () => {
      if (!reloaded && fills(r.host).length === 2) {
        reloaded = true;
        r.host.userNavigate(`${T}/login/both`);
      }
    };
    const summary = await r.run();
    expect(reloaded).toBe(true);
    expect(stepCodes(summary)).toEqual(['login=done']);
    expect(fills(r.host)).toEqual(['#uid', '#pw', '#uid', '#pw', '#cap']);
    expect(r.host.clicks()).toEqual(['#both-go']);
  });
});

describe('RefreshEngine: an adapter may lower the CAPTCHA tries (review round 2, S6)', () => {
  it('two tries when the adapter says 2', async () => {
    const r = adapterRig({
      adapter: { ...twoStepAdapter(), maxCaptchaAttempts: 2 },
      host: (c) => twoStepHost(c),
      logins: [login()],
      answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(captcha_wrong)']);
    expect(r.prompter.requests.map((q) => q.maxAttempts)).toEqual([2, 2]);
    expect(r.host.clicks().filter((s) => s === '#pw-go')).toHaveLength(2);
  });

  it('never more than the engine cap, whatever the adapter says', async () => {
    const r = adapterRig({
      adapter: { ...twoStepAdapter(), maxCaptchaAttempts: 9 },
      host: (c) => twoStepHost(c),
      logins: [login()],
      answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }, { value: 'DDDD' }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(captcha_wrong)']);
    expect(r.prompter.requests).toHaveLength(3);
  });
});
