/**
 * A tiny made-up bank for engine tests that need control the example bank
 * does not give: a login goal that depends on the login mode, a page between
 * login and home with nothing for the app to fill, and a logout hook. Inline
 * pages only; nothing contacts a site.
 */
import type { Action, BankAdapter, Goal, ParsedPage, Stage, UrlState } from '../adapter';
import { isActionable } from '../dom';
import type { FakeClock } from '../clock';
import type { AccountRead, Classification, LoginMode, LoginTarget, View } from '../types';

import { FakeHost, fixedSecrets, type Transition } from './fake-host';
import { SENTINEL } from './scenario';

export const STUB = 'https://stub.example';

export const STUB_SEL = {
  user: '#u',
  pass: '#p',
  go: '#go',
  next: '#next',
  accounts: '#acc',
  logout: '#logout',
  logoutYes: '#logout-yes',
};

const page = (body: string) => ({ html: `<!doctype html><html><head><title>Stub</title></head><body>${body}</body></html>` });

const PAGES = {
  [`${STUB}/login`]: page('<input id="u"><input id="p" type="password"><button id="go">Log in</button>'),
  [`${STUB}/step`]: page('<p id="interim">One more step</p><button id="next">Next</button>'),
  [`${STUB}/wait`]: page('<p id="interim">Please wait</p>'),
  [`${STUB}/app/home`]: page('<div id="home"><a id="acc">Accounts</a></div><button id="logout">Logout</button>'),
  [`${STUB}/app/accounts`]: page('<div id="accounts"><span id="bal">100.50</span></div><button id="logout">Logout</button>'),
  [`${STUB}/app/confirm`]: page('<div id="home"></div><div role="dialog"><p>Log out?</p><button id="logout-yes">Logout</button></div>'),
  [`${STUB}/app/confirm-blocked`]: page('<div id="home"></div><div class="blocker">Session alert</div><div role="dialog"><button id="logout-yes">Logout</button></div>'),
  [`${STUB}/app/bye`]: page('<p>You have logged out</p>'),
  [`${STUB}/app/reset`]: page('<div role="dialog"><h2>Reset your password</h2><button id="reset">Reset</button></div>'),
  // A radio whose click changes nothing in the serialized page (a live property), then Next.
  [`${STUB}/radio`]: page('<p id="interim">Choose</p><input type="radio" id="pick"><button id="next">Next</button>'),
  // Two popups that a single-page app shows one after the other in the same document.
  [`${STUB}/app/popup1`]: page('<div id="home"><a id="acc">Accounts</a></div><div role="dialog"><p>First tip</p><button id="later">Later</button></div>'),
  // A page whose markup keeps changing (a clock) while a click on it does nothing.
  [`${STUB}/app/tick1`]: page('<div id="home"><a id="acc">Accounts</a><span>10:00:01</span></div>'),
  [`${STUB}/app/tick2`]: page('<div id="home"><a id="acc">Accounts</a><span>10:00:02</span></div>'),
  [`${STUB}/app/popup2`]: page('<div id="home"><a id="acc">Accounts</a></div><div role="dialog"><p>Second tip</p><button id="later">Later</button></div>'),
};

export interface StubScenario {
  /** Where Log in goes when the credentials are right. */
  afterLogin?: '/step' | '/wait' | '/app/home' | '/app/reset' | '/radio' | '/app/popup1' | '/app/tick1';
  /** The login URL already shows a logged-in page (a session still open). */
  sessionOpen?: boolean;
  /** Where the Accounts link goes. */
  accountsTo?: '/app/accounts' | '/app/reset';
  /** Where Logout goes. */
  logoutTo?: '/app/confirm' | '/app/confirm-blocked' | '/app/reset' | '/app/bye' | '/app/home' | '/login';
  /** What the vault returns as the password (to test a refused login). */
  password?: string;
  /** How long the page Logout goes to stays loading. Default: at once. */
  logoutLoadMs?: number;
}

export function stubHost(clock: FakeClock, sc: StubScenario = {}, loginId = 'stub-1'): FakeHost {
  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (u: string, sel: string, t: Transition) => ((clicks[`${STUB}${u}`] ??= {})[sel] = t);
  on('/login', STUB_SEL.go, {
    decide: (f) =>
      f.get(STUB_SEL.user) === SENTINEL.username && f.get(STUB_SEL.pass) === SENTINEL.password
        ? { goto: `${STUB}${sc.afterLogin ?? '/app/home'}` }
        : { goto: `${STUB}/login` },
  });
  on('/step', STUB_SEL.next, { goto: `${STUB}/app/home` });
  on('/radio', STUB_SEL.next, { goto: `${STUB}/app/home` });
  let popups = 0;
  on('/app/popup1', '#later', { decide: () => ({ morph: `${STUB}${++popups === 1 ? '/app/popup2' : '/app/home'}` }) });
  on('/app/popup1', STUB_SEL.accounts, { goto: `${STUB}/app/accounts` });
  let ticks = 0;
  on('/app/tick1', STUB_SEL.accounts, { decide: () => ({ morph: `${STUB}${++ticks % 2 ? '/app/tick2' : '/app/tick1'}` }) });
  on('/app/home', STUB_SEL.accounts, { goto: `${STUB}${sc.accountsTo ?? '/app/accounts'}` });
  for (const u of ['/app/home', '/app/accounts']) on(u, STUB_SEL.logout, { goto: `${STUB}${sc.logoutTo ?? '/app/confirm'}` });
  for (const u of ['/app/confirm', '/app/confirm-blocked']) on(u, STUB_SEL.logoutYes, { goto: `${STUB}/app/bye` });
  return new FakeHost({
    pages: { ...PAGES },
    clicks,
    redirects: sc.sessionOpen ? { [`${STUB}/login`]: `${STUB}/app/home` } : undefined,
    slowLoadsMs: sc.logoutLoadMs ? { [`${STUB}${sc.logoutTo ?? '/app/confirm'}`]: sc.logoutLoadMs } : undefined,
    secrets: fixedSecrets({ [loginId]: { username: SENTINEL.username, password: sc.password ?? SENTINEL.password } }),
    clock,
  });
}

export function stubLogin(loginMode: LoginMode, id = 'stub-1'): LoginTarget {
  return {
    id,
    bank: 'STUB',
    label: 'Stub - Example',
    loginMode,
    accounts: [{ id: `${id}-acc-1234`, kind: 'savings', last4: '1234', hasFds: false }],
  };
}

const shown = (doc: Document, sel: string) => {
  const el = doc.querySelector(sel);
  return !!el && isActionable(el);
};

function view(doc: Document): View {
  if (doc.querySelector('#reset')) return 'security_prompt';
  if (doc.querySelector('#u') || doc.querySelector('#interim')) return 'login';
  if (doc.querySelector('#accounts')) return 'accounts';
  if (doc.querySelector('#home')) return 'home';
  return 'unknown';
}

export interface StubOptions {
  /** Opts in to the engine waiting on a login page with nothing to fill (autofill and auto). Default true. */
  waitsOnLoginSteps?: boolean;
  /** Every goal `next` is called with, in order. */
  goals?: Goal[];
  /** Adds a logout hook; counts its calls. */
  logout?: { calls: number };
}

/** The stub adapter. In autofill only, it clicks the in-between page's Next button. */
export function stubAdapter(o: StubOptions = {}): BankAdapter {
  const adapter: BankAdapter = {
    bank: 'STUB',
    displayName: 'Stub',
    origins: [STUB],
    loginUrl: `${STUB}/login`,
    layouts: ['desktop'],
    views: ['login', 'home', 'accounts', 'security_prompt', 'unknown'],
    maxLoginMode: 'auto',
    blockers: ['#reset', '.blocker'],
    waitsOnLoginSteps: o.waitsOnLoginSteps ?? true,
    classify(p: ParsedPage): Classification {
      return { view: view(p.doc), layout: 'desktop' };
    },
    urlState(url: string): UrlState {
      const path = new URL(url).pathname;
      if (path === '/app/reset') return 'security_prompt';
      if (path.startsWith('/app/')) return 'post_login';
      return url.startsWith(STUB) ? 'pre_login' : 'unknown';
    },
    next(goal: Goal, p: ParsedPage, c: Classification): Action | Stage {
      o.goals?.push(goal);
      if (c.view === 'security_prompt') return { type: 'blocked', reason: 'security_prompt' };
      if (c.view === 'login') {
        const mode = goal.kind === 'login' ? goal.mode : undefined;
        const tapped = goal.kind === 'login' ? (goal.tapped ?? []) : [];
        if (mode === 'autofill' && shown(p.doc, '#pick') && !tapped.includes('#pick')) return { type: 'click', selector: '#pick', label: 'Choose' };
        if (mode === 'autofill' && shown(p.doc, STUB_SEL.next)) return { type: 'click', selector: STUB_SEL.next, label: 'Next' };
        return { type: 'needs_user', kind: 'login' };
      }
      if (c.view === 'unknown') return { type: 'blocked', reason: 'unknown_page' };
      if (goal.kind === 'login') return { type: 'ready' };
      if (shown(p.doc, '#later')) return { type: 'click', selector: '#later', label: 'Later' };
      if (c.view === 'accounts') return { type: 'ready' };
      return shown(p.doc, STUB_SEL.accounts) ? { type: 'click', selector: STUB_SEL.accounts, label: 'Accounts' } : { type: 'blocked', reason: 'unknown_page' };
    },
    recoverUrl: () => null,
    loginForm(p: ParsedPage) {
      return p.doc.querySelector('#u') ? { username: STUB_SEL.user, password: STUB_SEL.pass, submit: STUB_SEL.go } : null;
    },
    otpForm: () => null,
    captchaForm: () => null,
    extractAccounts(p: ParsedPage): AccountRead[] {
      const bal = p.doc.querySelector('#bal');
      return bal ? [{ last4: '1234', kind: 'savings', balance: Number(bal.textContent) }] : [];
    },
    extractFds: () => [],
  };
  const counter = o.logout;
  if (counter) {
    (adapter as BankAdapter & { logout: unknown }).logout = (p: ParsedPage, c: Classification): Action | null => {
      counter.calls += 1;
      if (c.view === 'security_prompt') return null;
      if (shown(p.doc, STUB_SEL.logoutYes)) return { type: 'click', selector: STUB_SEL.logoutYes, label: 'Confirm logout' };
      if (shown(p.doc, STUB_SEL.logout)) return { type: 'click', selector: STUB_SEL.logout, label: 'Logout' };
      return null;
    };
  }
  return adapter;
}

/**
 * The person at the bank page: every `everyMs`, on the login page, types the
 * credentials (user_types) and taps Log in once something is in the fields; on
 * the waiting page, moves on to home after `waitPageMs` (or never).
 */
export function stubPerson(
  clock: FakeClock,
  host: FakeHost,
  o: { typesCredentials: boolean; leaveWaitPage?: boolean; tapsNext?: boolean; tapLoginAfterMs?: number; waitPageMs?: number },
  everyMs = 2000,
): void {
  let onWaitSince: number | null = null;
  const t0 = clock.now();
  const loop = (): void => {
    void clock.sleep(everyMs).then(() => {
      const u = host.currentUrl;
      if (u === `${STUB}/login`) {
        if (o.typesCredentials) {
          host.userType(STUB_SEL.user, SENTINEL.username);
          host.userType(STUB_SEL.pass, SENTINEL.password);
        }
        if (host.hasFilledFields() && clock.now() - t0 >= (o.tapLoginAfterMs ?? 0)) host.userClick(STUB_SEL.go);
      } else if (u === `${STUB}/step` && o.tapsNext) {
        host.userClick(STUB_SEL.next);
      } else if (u === `${STUB}/wait` && (o.leaveWaitPage ?? true)) {
        onWaitSince ??= clock.now();
        if (clock.now() - onWaitSince >= (o.waitPageMs ?? 6000)) host.userNavigate(`${STUB}/app/home`);
      }
      loop();
    });
  };
  loop();
}
