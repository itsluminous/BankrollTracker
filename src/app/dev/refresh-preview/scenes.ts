/**
 * Dev preview only (imported by page.dev.tsx, which `next build` never sees).
 * Builds the engine's fake host over the synthetic example-bank fixture pages
 * and drives the real engine on a fake clock, so every dialog state can be
 * reached without a bank, a network or Supabase.
 */
import {
  FakeClock,
  MemoryRefreshStore,
  MemoryResultSink,
  RefreshEngine,
  type BankAdapter,
  type CapturedImage,
  type LoginTarget,
  type PromptRequest,
  type SecretResolver,
  type UserPrompter,
} from '@/lib/refresh';
import { exampleAdapter } from '@/lib/refresh/adapters/example';
import { recordDateOf } from '@/lib/refresh-ui/deps';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '@/lib/refresh/testing/fake-host';

/** The synthetic values the example bank's fixture pages accept. Not real credentials. */
export const PREVIEW_CODES = { otp: '908172', captcha: 'Q7XK' };
export const PREVIEW_CREDS = { username: 'SENTINEL-USER-7f3a', password: 'SENTINEL-PASS-9c1e' };
const CREDS = PREVIEW_CREDS;
const D = 'https://bank.example';

export interface PreviewScenario {
  captcha?: boolean;
  otp?: boolean;
  landing?: string;
  /** Logins whose stored password the synthetic bank refuses. */
  wrongPasswordFor?: string[];
  /** The maintenance bank's login page is sent to its maintenance page (the host refuses it). */
  maintenance?: boolean;
}

/** The example bank as a stand-in for PNB's attempt-lock limit (3), for the blocked-login scenes. */
export const PREVIEW_LOCKING_BANK: BankAdapter = { ...exampleAdapter, bank: 'EXAMPLE_LOCKING', displayName: 'PNB', loginAttemptLimit: 3 };

/** A bank whose login page its server sends to its maintenance page (scene 'maintenance'). */
export const PREVIEW_MAINTENANCE_BANK: BankAdapter = {
  ...exampleAdapter,
  bank: 'EXAMPLE_MAINTENANCE',
  displayName: 'PNB',
  loginUrl: 'https://bank.example/login?bank=down',
  maintenancePages: ['https://maintenance.example/down.html'],
};

/** `locking`: the PNB login uses PREVIEW_LOCKING_BANK; `maintenance`: PREVIEW_MAINTENANCE_BANK. */
export function previewLogins(locking = false, maintenance = false): LoginTarget[] {
  const accounts = (id: string) => [
    { id: `${id}-acc-1234`, kind: 'savings' as const, last4: '1234', hasFds: true },
    { id: `${id}-acc-5678`, kind: 'current' as const, last4: '5678', hasFds: false },
  ];
  return [
    { id: 'login-hdfc', bank: 'EXAMPLE', label: 'HDFC - User1', loginMode: 'auto', accounts: accounts('login-hdfc') },
    {
      id: 'login-pnb',
      bank: locking ? PREVIEW_LOCKING_BANK.bank : maintenance ? PREVIEW_MAINTENANCE_BANK.bank : 'EXAMPLE',
      label: 'PNB - User3',
      loginMode: 'auto',
      accounts: accounts('login-pnb'),
    },
  ];
}

/** A synthetic CAPTCHA picture drawn on a canvas. */
function captchaImage(): CapturedImage {
  if (typeof document === 'undefined') return { mime: 'image/png', base64: '' };
  const c = document.createElement('canvas');
  c.width = 180;
  c.height = 56;
  const g = c.getContext('2d');
  if (!g) return { mime: 'image/png', base64: '' };
  g.fillStyle = '#f4f1e8';
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 6; i++) {
    g.strokeStyle = `rgba(80,80,80,${0.2 + i * 0.05})`;
    g.beginPath();
    g.moveTo(0, 8 + i * 8);
    g.bezierCurveTo(50, i * 10, 120, 56 - i * 7, 180, 10 + i * 6);
    g.stroke();
  }
  g.font = 'bold 30px serif';
  g.fillStyle = '#2b3a55';
  [...PREVIEW_CODES.captcha].forEach((ch, i) => {
    g.save();
    g.translate(28 + i * 36, 40);
    g.rotate((i % 2 ? 1 : -1) * 0.18);
    g.fillText(ch, 0, 0);
    g.restore();
  });
  return { mime: 'image/png', base64: c.toDataURL('image/png').split(',')[1], width: c.width, height: c.height };
}

/** The example bank's desktop flow, as in the engine's test scenario. */
/** `secrets`: what the host fills with; default the synthetic values above. */
export function previewHost(clock: FakeClock, pages: Record<string, FakePage>, logins: LoginTarget[], sc: PreviewScenario = {}, secrets?: SecretResolver): FakeHost {
  const useCaptcha = sc.captcha ?? true;
  const useOtp = sc.otp ?? true;
  const landing = `${D}${sc.landing ?? '/app/home'}`;
  const afterLogin = useOtp ? `${D}/login/otp` : landing;
  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (url: string, sel: string, t: Transition) => ((clicks[url] ??= {})[sel] = t);
  const credsOk = (f: ReadonlyMap<string, string>) => f.get('#user') === CREDS.username && f.get('#pass') === CREDS.password;
  for (const u of [`${D}/login`, `${D}/login?e=1`]) {
    on(u, '#login-btn', { decide: (f) => (credsOk(f) ? { goto: useCaptcha ? `${D}/login/captcha` : afterLogin } : { goto: `${D}/login?e=1` }) });
  }
  for (const u of [`${D}/login/captcha`, `${D}/login/captcha?e=1`]) {
    on(u, '#captcha-submit', { decide: (f) => ({ goto: f.get('#captcha-input') === PREVIEW_CODES.captcha ? afterLogin : `${D}/login/captcha?e=1` }) });
  }
  for (const u of [`${D}/login/otp`, `${D}/login/otp?e=1`]) {
    on(u, '#otp-submit', { decide: (f) => ({ goto: f.get('#otp') === PREVIEW_CODES.otp ? landing : `${D}/login/otp?e=1` }) });
  }
  for (const p of ['/app/home', '/app/accounts', '/app/deposits', '/app/welcome']) {
    on(`${D}${p}`, 'a#nav-accounts', { goto: `${D}/app/accounts` });
    on(`${D}${p}`, 'a#nav-deposits', { goto: `${D}/app/deposits` });
  }
  const fixed: Record<string, typeof CREDS> = {};
  for (const l of logins) fixed[l.id] = sc.wrongPasswordFor?.includes(l.id) ? { ...CREDS, password: 'SENTINEL-WRONG-0000' } : CREDS;
  const host = new FakeHost({
    pages,
    clicks,
    secrets: secrets ?? fixedSecrets(fixed),
    clock,
    maintenanceRedirects: sc.maintenance ? [PREVIEW_MAINTENANCE_BANK.loginUrl] : [],
  });
  const capture = host.captureRect.bind(host);
  host.captureRect = async (selector, signal) => {
    await capture(selector, signal);
    return captchaImage();
  };
  return host;
}

/** Lets pending promise chains run, then moves the fake clock to its next timer. */
export async function tick(clock: FakeClock): Promise<boolean> {
  await new Promise((r) => setTimeout(r, 0));
  const moved = clock.advanceToNext();
  await new Promise((r) => setTimeout(r, 0));
  return moved;
}

/** Answers every OTP and CAPTCHA except for the listed logins, which never answer. */
class AutoPrompter implements UserPrompter {
  constructor(private readonly silent: readonly string[]) {}
  request(req: PromptRequest, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      if (this.silent.includes(req.bankLoginId)) return;
      resolve(req.kind === 'otp' ? PREVIEW_CODES.otp : PREVIEW_CODES.captcha);
    });
  }
}

/**
 * Runs one full refresh to the end in which the HDFC login's OTP times out,
 * so the store holds a partial run for the retry offer and the web panel.
 * `locking`: the PNB login is on a bank with an attempt-lock limit and its
 * password is refused, so the offer shows it blocked.
 */
export async function seedPartialRun(clock: FakeClock, store: MemoryRefreshStore, pages: Record<string, FakePage>, locking = false): Promise<void> {
  const logins = previewLogins(locking);
  const engine = new RefreshEngine({
    host: previewHost(clock, pages, logins, { captcha: false, ...(locking ? { wrongPasswordFor: ['login-pnb'] } : {}) }),
    adapters: [exampleAdapter, PREVIEW_LOCKING_BANK],
    store,
    sink: new MemoryResultSink(),
    prompter: new AutoPrompter(['login-hdfc']),
    clock,
  });
  let done = false;
  const run = engine.run({ recordDate: recordDateOf(clock), mode: 'full', logins }).finally(() => (done = true));
  for (let i = 0; i < 20_000 && !done; i++) await tick(clock);
  await run;
}
