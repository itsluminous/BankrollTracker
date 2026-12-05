/**
 * Test scaffolding for the example bank: a FakeHost wired to the synthetic
 * fixtures, a scripted prompter standing in for the user, and a driver that
 * advances a FakeClock until a promise settles, so a 5-minute wait takes
 * milliseconds.
 */
import * as path from 'path';
import type { FakeClock } from '../clock';
import type { PromptRequest, UserPrompter } from '../prompter';
import type { LoginTarget } from '../types';
import { FakeHost, fixedSecrets, type Transition } from './fake-host';
import { fixturePages, loadFixtureSet } from './fixture-harness';

export const EXAMPLE_FIXTURES = path.join(__dirname, '..', '__fixtures__', 'example');

export const SENTINEL = {
  username: 'SENTINEL-USER-7f3a',
  password: 'SENTINEL-PASS-9c1e',
  otp: '908172',
  captcha: 'Q7XK',
};

const D = 'https://bank.example';
const M = 'https://m.bank.example';

export interface ExampleScenario {
  layout?: 'desktop' | 'mobile';
  /** Desktop only: skip the separate CAPTCHA page. */
  captcha?: boolean;
  otp?: boolean;
  /** The last login step opens the logged-in page in a new tab, as PNB does. */
  newTabAfterLogin?: boolean;
  /** Logged-in landing page; use /app/welcome for the security prompt. */
  landing?: string;
  /** Pages to leave out, so their URL serves an empty page. */
  missingPages?: string[];
  /** Extra server redirects, URL to URL. */
  redirects?: Record<string, string>;
  /** The password the vault returns, to test a rejected login. */
  password?: string;
  /** With newTabAfterLogin: the new tab sits on about:blank this long first. */
  newTabDelayMs?: number;
  /** Runs inside the vault when the host resolves a credential. */
  onResolve?: (field: 'username' | 'password') => void;
}

export function exampleLogin(id = 'login-1', overrides: Partial<LoginTarget> = {}): LoginTarget {
  return {
    id,
    bank: 'EXAMPLE',
    label: 'Example - Ravi',
    loginMode: 'auto',
    accounts: [
      { id: `${id}-acc-1234`, kind: 'savings', last4: '1234', hasFds: true },
      { id: `${id}-acc-5678`, kind: 'current', last4: '5678', hasFds: false },
    ],
    ...overrides,
  };
}

export function exampleHost(clock: FakeClock, sc: ExampleScenario = {}, loginIds: string[] = ['login-1']): FakeHost {
  const set = loadFixtureSet(EXAMPLE_FIXTURES);
  const layout = sc.layout ?? 'desktop';
  const O = layout === 'mobile' ? M : D;
  const useCaptcha = layout === 'desktop' && (sc.captcha ?? true);
  const useOtp = sc.otp ?? true;
  const landing = `${O}${sc.landing ?? '/app/home'}`;
  const toLanding: Transition = sc.newTabAfterLogin ? { openWindow: landing, delayMs: sc.newTabDelayMs } : { goto: landing };
  const after = (target: string): { goto: string } | { openWindow: string; delayMs?: number } =>
    target === landing ? toLanding : { goto: target };

  const credsOk = (f: ReadonlyMap<string, string>, u: string, p: string) =>
    f.get(u) === SENTINEL.username && f.get(p) === SENTINEL.password;
  const afterLogin = useOtp ? `${O}/login/otp` : landing;

  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (url: string, sel: string, t: Transition) => ((clicks[url] ??= {})[sel] = t);

  if (layout === 'desktop') {
    for (const u of [`${D}/login`, `${D}/login?e=1`]) {
      on(u, '#login-btn', {
        decide: (f) =>
          credsOk(f, '#user', '#pass') ? after(useCaptcha ? `${D}/login/captcha` : afterLogin) : { goto: `${D}/login?e=1` },
      });
    }
    for (const u of [`${D}/login/captcha`, `${D}/login/captcha?e=1`]) {
      on(u, '#captcha-submit', {
        decide: (f) => (f.get('#captcha-input') === SENTINEL.captcha ? after(afterLogin) : { goto: `${D}/login/captcha?e=1` }),
      });
    }
    for (const u of [`${D}/login/otp`, `${D}/login/otp?e=1`]) {
      on(u, '#otp-submit', { decide: (f) => (f.get('#otp') === SENTINEL.otp ? after(landing) : { goto: `${D}/login/otp?e=1` }) });
    }
    for (const p of ['/app/home', '/app/accounts', '/app/deposits', '/app/welcome']) {
      on(`${D}${p}`, 'a#nav-accounts', { goto: `${D}/app/accounts` });
      on(`${D}${p}`, 'a#nav-deposits', { goto: `${D}/app/deposits` });
    }
  } else {
    for (const u of [`${M}/login`, `${M}/login?e=1`]) {
      on(u, 'button.m-submit', {
        decide: (f) =>
          !credsOk(f, 'input[name="uid"]', 'input[name="pwd"]') || f.get('input[name="cap"]') !== SENTINEL.captcha
            ? { goto: `${M}/login?e=1` }
            : after(afterLogin),
      });
    }
    on(`${M}/login/otp`, 'button.m-otp-go', {
      decide: (f) => (f.get('input[name="otp"]') === SENTINEL.otp ? after(landing) : { goto: `${M}/login/otp` }),
    });
    for (const p of ['/app/home', '/app/accounts', '/app/deposits', '/app/welcome']) {
      on(`${M}${p}`, 'button[data-tab="accounts"]', { goto: `${M}/app/accounts` });
      on(`${M}${p}`, 'button[data-tab="deposits"]', { goto: `${M}/app/deposits` });
    }
  }

  const secrets: Record<string, { username: string; password: string }> = {};
  for (const id of loginIds) secrets[id] = { username: SENTINEL.username, password: sc.password ?? SENTINEL.password };

  const pages = fixturePages(set);
  for (const u of sc.missingPages ?? []) delete pages[u];
  const vault = fixedSecrets(secrets);
  return new FakeHost({
    pages,
    clicks,
    redirects: { ...(layout === 'mobile' ? { [`${D}/login`]: `${M}/login` } : {}), ...(sc.redirects ?? {}) },
    secrets: {
      resolve: async (ref, signal) => {
        sc.onResolve?.(ref.field);
        return vault.resolve(ref, signal);
      },
    },
    clock,
  });
}

/**
 * The user in autofill mode: every `everyMs`, if something was typed into the
 * focused page, taps the first of `buttons` that page has.
 */
export function tapWhenFilled(clock: FakeClock, host: FakeHost, buttons: string[], everyMs = 2000): void {
  const loop = (): void => {
    void clock.sleep(everyMs).then(() => {
      if (host.hasFilledFields()) buttons.some((b) => host.userClick(b));
      loop();
    });
  };
  loop();
}

/**
 * One scripted answer from the user. `onPage` runs first (the user acting on
 * the bank page); `value` then answers the in-app prompt. Both together is the
 * accidental-Enter case: the page moved on and the app also got a value.
 */
export type Answer = { value?: string; onPage?: () => void; afterMs?: number } | { never: true } | { skip: true };

export class ScriptedPrompter implements UserPrompter {
  readonly requests: PromptRequest[] = [];
  constructor(
    private readonly clock: FakeClock,
    private readonly answers: Answer[],
  ) {}

  request(req: PromptRequest, signal: AbortSignal): Promise<string> {
    this.requests.push(req);
    const a = this.answers.shift() ?? { never: true };
    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      if ('never' in a) return;
      if ('skip' in a) {
        reject(new Error('dismissed'));
        return;
      }
      this.clock.sleep(a.afterMs ?? 1000, signal).then(
        () => {
          a.onPage?.();
          if (a.value !== undefined) resolve(a.value);
        },
        () => undefined,
      );
    });
  }
}

/** Advances the fake clock to each next timer until `promise` settles. */
export async function settle<T>(clock: FakeClock, promise: Promise<T>, maxSteps = 20_000): Promise<T> {
  let done = false;
  let value: T | undefined;
  let error: unknown;
  let failed = false;
  promise.then(
    (v) => {
      done = true;
      value = v;
    },
    (e) => {
      done = true;
      failed = true;
      error = e;
    },
  );
  for (let i = 0; i < maxSteps; i++) {
    await new Promise((r) => setTimeout(r, 0));
    if (done) break;
    if (!clock.advanceToNext()) {
      await new Promise((r) => setTimeout(r, 0));
      if (done) break;
      throw new Error('settle: promise is stuck with no pending timers');
    }
  }
  if (!done) throw new Error('settle: too many steps');
  if (failed) throw error;
  return value as T;
}
