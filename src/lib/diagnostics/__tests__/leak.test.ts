/**
 * The refresh log's falsifier (share-failed-run-logs DESIGN.md, probes/leak-probe.mjs as a test):
 * every field the app holds is filled with a poison value, and the log must hold none of them and
 * no run of 4 or more digits outside ids, dates, times and versions. Checked three ways: synthetic
 * events with poison in every slot, a stored record edited to hold poison, and real engine runs of
 * the HDFC and PNB adapters over their synthetic fixture pages.
 *
 * LEAK_SERIALIZER=naive runs the same checks over a naive serializer (the run's events as JSON),
 * which must fail them: that is what shows the checks can fail at all.
 */
import { hdfcAdapter } from '@/lib/refresh/adapters/hdfc';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import { FakeClock } from '@/lib/refresh/clock';
import { RefreshEngine } from '@/lib/refresh/engine';
import type { RefreshEvent, StepView } from '@/lib/refresh/events';
import { MemoryResultSink } from '@/lib/refresh/prompter';
import { MemoryRefreshStore } from '@/lib/refresh/storage';
import { hdfcHost, hdfcLogin } from '@/lib/refresh/testing/hdfc-scenario';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { pnbHost, pnbLogin } from '@/lib/refresh/testing/pnb-scenario';
import { ScriptedPrompter, SENTINEL, settle } from '@/lib/refresh/testing/scenario';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import type { LoginTarget } from '@/lib/refresh/types';
import { formatLog } from '../format';
import { DiagnosticsRecorder, type NativeDiagEvent } from '../recorder';
import { LOG_KEY_PREFIX, RefreshLogStore } from '../store';
import { memoryKeyValueStorage } from '../testing/samples';

blockNetwork();

const POISON = {
  name: 'Ravi Kumar',
  user: 'CUST98765432',
  last4: '4321',
  acct: '50100123454321',
  amount: '123456.78',
  pwd: 'S3cret!pw',
  otp: '839201',
  cookie: 'SESSIONID=abcd1234',
  query: 'code=AUTHCODE77',
  title: 'Welcome Ravi',
  html: '<input value="S3cret!pw">',
  email: 'ravi@example.com',
  model: 'Pixel 7',
};
const P = Object.values(POISON);

/**
 * Poison found in `text`, and runs of 4+ digits left once ids, dates, times and versions are taken
 * out. A version is masked only where the log prints one: after "App ", "Android " and "WebView ",
 * so a decimal amount anywhere else (98765.43) still counts as a digit run.
 */
export function leakFindings(text: string, extra: string[] = []): string[] {
  const found = [...P, ...extra].filter((p) => text.includes(p)).map((p) => `poison: ${p}`);
  const digits = text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}/g, '<date>')
    .replace(/\d{2}:\d{2}:\d{2}/g, '<time>')
    .replace(/\(build \d+\)/g, '(build)')
    .replace(/\b(App|Android|WebView) \d+(\.\d+){0,3}\b/g, '$1 <ver>')
    .match(/\d{4,}/g);
  return [...found, ...(digits ?? []).map((d) => `digits: ${d}`)];
}

describe('the leak check itself', () => {
  it('counts a decimal amount, and masks only the versions the log names', () => {
    expect(leakFindings('balance 98765.43 and 7500.25')).toEqual(['digits: 98765', 'digits: 7500']);
    expect(leakFindings('App 0.1.15 (build 16) · Android app\nAndroid 14 (API 34) · WebView 131.0.6778.135')).toEqual([]);
  });
});

/** What "serialize the run" would be without the allowlist: everything the app holds, as JSON. */
function naiveSerializer(events: unknown[], env: unknown): string {
  return JSON.stringify({ env, events });
}

const NAIVE = process.env.LEAK_SERIALIZER === 'naive';

const RUN = '3f9c2a71-5b8e-4d20-9a61-0c7e2b9d4f13';
const T0 = Date.UTC(2026, 11, 12, 3, 44, 2);
const s = (sec: number) => T0 + sec * 1000;

/** A step view as the engine sends it today: the label with the holder's name, the account's last 4. */
function poisonedStep(id: string, order: number, kind: StepView['kind'], accountId: string | null): StepView {
  return {
    id,
    order,
    kind,
    status: 'pending',
    errorCode: null,
    bankLoginId: `login ${POISON.name} ${POISON.user}`,
    bankLabel: `HDFC - ${POISON.name}`,
    accountId,
    accountLast4: accountId ? POISON.last4 : null,
    accountKind: accountId ? 'savings' : null,
    retryOf: null,
    startedAt: null,
    finishedAt: null,
  };
}

const LOGIN_ID = `login ${POISON.name} ${POISON.user}`;
const env = { platform: 'Android app' as const, version: '0.1.14', build: 15, android: '14', sdk: 34, webview: '131.0.6778.135', layout: 'mobile' as const, width: 393, height: 851, orientation: 'portrait' as const };
// Fields the app could hand the recorder by mistake; none may reach the log.
const envPoison = { ...env, model: POISON.model, userAgent: `Mozilla/5.0 (Linux; Android 14; ${POISON.model}) ${POISON.email}`, name: POISON.name } as typeof env;

function poisonedEvents(): RefreshEvent[] {
  const steps = [poisonedStep(`st0 ${POISON.acct}`, 0, 'login', null), poisonedStep('st1', 1, 'balance', `acct ${POISON.acct}`), poisonedStep('st2', 2, 'fds', `acct ${POISON.acct}`)];
  const st0 = steps[0].id;
  const failed = { ...steps[0], status: 'failed' as const, errorCode: 'cancelled' as const, startedAt: s(1), finishedAt: s(399) };
  return [
    { type: 'run_started', at: s(0), runId: RUN, recordDate: '2026-12-12', mode: 'full', parentRunId: null, steps },
    { type: 'login_mode', at: s(1), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, requested: 'auto', used: 'auto' },
    { type: 'step_changed', at: s(1), runId: RUN, step: { ...steps[0], status: 'running', startedAt: s(1) } },
    { type: 'bank_page', at: s(1), runId: RUN, visible: true, origin: `https://now.hdfc.bank.in/?${POISON.query}` },
    { type: 'action', at: s(1), runId: RUN, stepId: st0, description: 'Open HDFC login page' },
    // A page as the engine reports it, and as a hostile caller could: query, fragment, ;params,
    // an account number and an e-mail in the path, a site outside the bank's.
    { type: 'diag_page', at: s(2), runId: RUN, stepId: st0, page: 'now.hdfc.bank.in /retail-app/', view: 'unknown', notice: null, loading: false },
    { type: 'diag_page', at: s(3), runId: RUN, stepId: st0, page: `now.hdfc.bank.in /retail-app/?${POISON.query}#${POISON.cookie}`, view: 'unknown', notice: null, loading: false },
    { type: 'diag_page', at: s(4), runId: RUN, stepId: st0, page: `now.hdfc.bank.in /a/${POISON.acct}/${POISON.email}/${POISON.name}`, view: 'login', notice: null, loading: false },
    { type: 'diag_page', at: s(5), runId: RUN, stepId: st0, page: `${POISON.name}.example /x`, view: 'home', notice: null, loading: false },
    // One poison per event, so a field that is dropped cannot hide another that would leak.
    { type: 'diag_page', at: s(6), runId: RUN, stepId: st0, page: POISON.title, view: 'login', notice: null, loading: false },
    { type: 'diag_page', at: s(6), runId: RUN, stepId: st0, page: 'now.hdfc.bank.in /retail-app/', view: POISON.html as never, notice: null, loading: false },
    { type: 'diag_page', at: s(6), runId: RUN, stepId: st0, page: 'now.hdfc.bank.in /retail-app/dashboard', view: 'home', notice: POISON.name as never, loading: false },
    // Letters-only words in a path: a username, a name with a dot, a token. Only listed path words survive.
    { type: 'diag_page', at: s(6), runId: RUN, stepId: st0, page: 'now.hdfc.bank.in /users/ravikumar/home', view: 'home', notice: null, loading: false },
    { type: 'diag_page', at: s(6), runId: RUN, stepId: st0, page: 'now.hdfc.bank.in /retail-app/RaviKumar', view: 'home', notice: null, loading: false },
    { type: 'action', at: s(7), runId: RUN, stepId: st0, description: 'Fill username' },
    { type: 'action', at: s(8), runId: RUN, stepId: st0, description: `Fill ${POISON.user}` },
    { type: 'action', at: s(9), runId: RUN, stepId: st0, description: `Click "Login ${POISON.name} ${POISON.acct}"` },
    { type: 'action', at: s(9), runId: RUN, stepId: st0, description: `Wait for ${POISON.title}` },
    { type: 'action', at: s(9), runId: RUN, stepId: st0, description: `Open ${POISON.email}` },
    { type: 'diag_wait', at: s(10), runId: RUN, stepId: st0, waitId: 1, phase: 'start', kind: 'selector', selector: `#acct-${POISON.acct}[title="${POISON.name}"] [data-x='${POISON.email}']`, timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(11), runId: RUN, stepId: st0, waitId: 1, phase: 'end', kind: 'selector', selector: null, timeoutMs: 10_000, met: true },
    { type: 'diag_wait', at: s(12), runId: RUN, stepId: st0, waitId: 2, phase: 'start', kind: POISON.name as never, selector: null, timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(12), runId: RUN, stepId: st0, waitId: 3, phase: 'start', kind: 'selector', selector: POISON.pwd, timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(12), runId: RUN, stepId: st0, waitId: 4, phase: 'start', kind: 'selector', selector: '[title="Ravi"]', timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(12), runId: RUN, stepId: st0, waitId: 5, phase: 'start', kind: 'filled', selector: 'li:has-text(Ravi Kumar)', timeoutMs: Number(POISON.acct) },
    { type: 'diag_wait', at: s(12), runId: RUN, stepId: st0, waitId: 5, phase: 'end', kind: 'filled', selector: null, timeoutMs: 10_000, met: POISON.name as never },
    { type: 'diag_native', at: s(13), runId: RUN, stepId: st0, code: `NOT_FOUND ${POISON.acct}` },
    { type: 'diag_native', at: s(14), runId: RUN, stepId: st0, code: 'NOT_FOUND' },
    { type: 'needs_user', at: s(15), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, kind: 'captcha', inApp: true, attempt: 1, maxAttempts: 3, deadline: s(315), image: { mime: 'image/png', base64: `${POISON.otp}${POISON.pwd}` } },
    { type: 'needs_user_cleared', at: s(20), runId: RUN, stepId: st0, outcome: 'answered' },
    { type: 'needs_user', at: s(20), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, kind: POISON.name as never, inApp: true, attempt: 1, maxAttempts: 3, deadline: s(315) },
    { type: 'needs_user', at: s(20), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, kind: 'otp', inApp: true, attempt: 1, maxAttempts: 3, deadline: s(315) },
    { type: 'needs_user_cleared', at: s(20), runId: RUN, stepId: st0, outcome: POISON.otp as never },
    { type: 'login_mode', at: s(20), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, requested: POISON.pwd as never, used: 'auto' },
    { type: 'login_mode', at: s(20), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, requested: 'auto', used: POISON.name as never },
    { type: 'login_mode', at: s(20), runId: RUN, stepId: st0, bankLoginId: LOGIN_ID, requested: 'auto', used: 'auto' },
    { type: 'step_changed', at: s(20), runId: RUN, step: { ...steps[1], status: POISON.name as never } },
    { type: 'step_changed', at: s(20), runId: RUN, step: { ...steps[1], errorCode: POISON.otp as never } },
    { type: 'step_changed', at: s(20), runId: RUN, step: { ...steps[1], accountKind: POISON.name as never } },
    { type: 'step_changed', at: s(20), runId: RUN, step: { ...steps[1], kind: POISON.name as never } },
    { type: 'step_changed', at: s(20), runId: RUN, step: { ...steps[1], order: Number(POISON.acct) } },
    { type: 'page_lock', at: s(21), runId: RUN, stepId: st0, locked: true },
    { type: 'account_saved', at: s(22), runId: RUN, accountId: `acct ${POISON.acct}`, last4: POISON.last4, balance: Number(POISON.amount), fdCount: 3 },
    { type: 'login_mode_lowered', at: s(23), runId: RUN, bankLoginId: LOGIN_ID, to: 'user_types', raiseBlockedUntil: s(9999) },
    {
      type: 'run_finished',
      at: s(399),
      runId: RUN,
      summary: {
        runId: RUN,
        recordDate: '2026-12-12',
        mode: 'full',
        parentRunId: null,
        status: 'cancelled',
        startedAt: s(0),
        finishedAt: s(399),
        steps: [failed, { ...steps[1], status: 'skipped', errorCode: 'cancelled', finishedAt: s(399) }, { ...steps[2], status: 'skipped', errorCode: 'cancelled', finishedAt: s(399) }],
        accounts: [{ accountId: `acct ${POISON.acct}`, bankLoginId: LOGIN_ID, bankLabel: `HDFC - ${POISON.name}`, last4: POISON.last4, kind: 'savings', balance: Number(POISON.amount), fdCount: 2, fdTotal: 99999, saved: true }],
        counts: { total: 3, done: 0, failed: 1, skipped: 2 },
        retryableStepIds: [],
        blockedLogins: [],
      },
    },
  ];
}

const poisonedNative: NativeDiagEvent[] = [
  { type: 'netError', code: POISON.acct },
  { type: 'netError', code: -8 },
  { type: 'navigationBlocked', maintenance: POISON.name },
  { type: 'navigationBlocked', maintenance: true },
  { type: 'rendererGone' },
];

/** Records `events` (and native events once the first step runs) and returns the shared text and what was stored. */
function recordAndFormat(events: RefreshEvent[], native: NativeDiagEvent[], logins: LoginTarget[], envIn = envPoison): { text: string; stored: string } {
  const storage = memoryKeyValueStorage();
  const store = new RefreshLogStore(storage, () => T0 + 60_000);
  const rec = new DiagnosticsRecorder({
    store,
    logins: logins.map((l) => ({ id: l.id, bank: l.bank, loginMode: l.loginMode })),
    env: envIn,
    now: () => T0 + 30_000,
    network: () => ({ online: true, effectiveType: POISON.name }),
    schedule: () => () => undefined,
  });
  let nativeSent = false;
  for (const e of events) {
    rec.onEvent(e);
    if (!nativeSent && e.type === 'step_changed' && e.step.status === 'running') {
      for (const n of native) rec.onNative(n);
      nativeSent = true;
    }
  }
  rec.dispose();
  const stored = [...storage.map.values()].join('\n');
  if (NAIVE) return { text: naiveSerializer(events, envIn), stored };
  const records = store.list();
  return { text: records.map(formatLog).join('\n\n'), stored };
}

const POISON_LOGIN: LoginTarget = { id: LOGIN_ID, bank: 'HDFC', label: `HDFC - ${POISON.name}`, loginMode: 'auto', accounts: [] };

describe('refresh log leak check (every field poisoned)', () => {
  it('the check itself catches a naive serializer', () => {
    expect(leakFindings(naiveSerializer(poisonedEvents(), envPoison)).length).toBeGreaterThan(5);
  });

  it('synthetic events: no poison and no 4+ digit run in the shared text', () => {
    const { text } = recordAndFormat(poisonedEvents(), poisonedNative, [POISON_LOGIN]);
    expect(leakFindings(text)).toEqual([]);
    if (NAIVE) return;
    // It still says what happened, value-free.
    expect(text).toContain('Login 1 · HDFC · mode auto (set auto)');
    expect(text).toContain('#1 balance (account 1 savings) · skipped · cancelled');
    expect(text).toContain('page   now.hdfc.bank.in /retail-app/ · view unknown');
    // A page that is not in path-rule form (the engine always sends it so) is not shown at all.
    expect(text).toContain('page   ? · view login');
    expect(text).toContain('action Click page control');
    expect(text).toContain('native NOT_FOUND');
    expect(text).toContain('net    main-frame error TIMEOUT');
    expect(text).toContain("nav    left the bank's site, refused (maintenance page)");
    expect(text).toContain('native bank page renderer stopped');
    expect(text).toContain('person captcha answered');
    expect(text).not.toMatch(/\?code|#SESSION/);
  });

  it('synthetic events: nothing raw is stored either', () => {
    const { stored } = recordAndFormat(poisonedEvents(), poisonedNative, [POISON_LOGIN]);
    expect(stored.length).toBeGreaterThan(0);
    expect(leakFindings(stored.replace(/"(at|startedAt|finishedAt|endAt)":\d+/g, '').replace(/"build":\d+/g, '').replace(/"(version|android|webview)":"[0-9.]+"/g, ''))).toEqual([]);
  });

  it('a stored record edited to hold poison is cleaned when it is read back', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => T0 + 60_000);
    const bad = {
      v: 1,
      run: { id: RUN, recordDate: '2026-12-12', mode: 'full', parentRunId: POISON.acct, status: 'partial', startedAt: T0, finishedAt: T0 + 1000, note: POISON.name },
      env: { ...envPoison, version: POISON.amount, webview: POISON.model, build: Number(POISON.acct) },
      logins: [{ bank: POISON.name, modeUsed: POISON.pwd, modeSet: 'auto', holder: POISON.name }],
      steps: [{ order: 0, kind: 'login', status: 'failed', errorCode: POISON.otp, login: 1, account: null, accountKind: null, startedAt: T0, finishedAt: T0 + 9, last4: POISON.last4 }],
      entries: [
        { t: 'page', at: T0, step: 0, page: `now.hdfc.bank.in /x/${POISON.acct}`, view: 'login', notice: null, loading: false },
        { t: 'page', at: T0, step: 0, page: `evil.example /${POISON.user}`, view: 'login', notice: null, loading: false },
        { t: 'action', at: T0, step: 0, text: `Click "${POISON.name}"` },
        { t: 'wait', at: T0, step: 0, id: 1, kind: 'selector', selector: `#a${POISON.acct}`, limitS: 10, met: true, endAt: T0 + 1 },
        { t: 'native', at: T0, step: 0, code: POISON.cookie },
        { t: 'net', at: T0, step: 0, code: Number(POISON.acct) },
        { t: 'person', at: T0, step: 0, kind: 'otp', outcome: POISON.otp },
        { t: 'html', at: T0, step: 0, html: POISON.html },
      ],
      dropped: 0,
    };
    storage.setItem(LOG_KEY_PREFIX + RUN, JSON.stringify(bad));
    const text = NAIVE ? JSON.stringify(bad) : store.list().map(formatLog).join('\n');
    expect(leakFindings(text)).toEqual([]);
    // Not vacuous: the record was read back, with its poison taken out.
    if (!NAIVE) expect(text).toContain(RUN);
  });

  it('a stored record with poison in any one field: the field is dropped, never shown', () => {
    const good = {
      v: 1,
      run: { id: RUN, recordDate: '2026-12-12', mode: 'full', parentRunId: null, status: 'partial', startedAt: T0, finishedAt: T0 + 1000 },
      env: { ...env, online: true, effectiveType: '4g' },
      logins: [{ bank: 'HDFC', modeUsed: 'auto', modeSet: 'auto' }],
      steps: [
        { order: 0, kind: 'login', status: 'done', errorCode: null, login: 1, account: null, accountKind: null, startedAt: T0, finishedAt: T0 + 9 },
        { order: 1, kind: 'balance', status: 'failed', errorCode: 'otp_timeout', login: 1, account: 1, accountKind: 'savings', startedAt: T0, finishedAt: T0 + 9 },
      ],
      entries: [
        { t: 'page', at: T0, step: 1, page: 'now.hdfc.bank.in /retail-app/', view: 'login', notice: null, loading: false },
        { t: 'action', at: T0, step: 1, text: 'Fill username' },
        { t: 'wait', at: T0, step: 1, id: 1, kind: 'selector', limitS: 10, met: true, endAt: T0 + 1 },
        { t: 'native', at: T0, step: 1, code: 'NOT_FOUND' },
        { t: 'net', at: T0, step: 1, code: -8 },
        { t: 'blocked', at: T0, step: 1, maintenance: true },
        { t: 'person', at: T0, step: 1, kind: 'otp', outcome: 'asked' },
      ],
      dropped: 3,
    };
    type Path = (string | number)[];
    const paths: Path[] = [
      ['run', 'recordDate'], ['run', 'mode'], ['run', 'status'], ['run', 'parentRunId'],
      ...['platform', 'version', 'build', 'android', 'sdk', 'webview', 'layout', 'width', 'height', 'orientation', 'online', 'effectiveType'].map((k) => ['env', k]),
      ['logins', 0, 'bank'], ['logins', 0, 'modeUsed'], ['logins', 0, 'modeSet'],
      ...['order', 'kind', 'status', 'errorCode', 'login', 'account', 'accountKind'].map((k) => ['steps', 1, k]),
      ['entries', 0, 'page'], ['entries', 0, 'view'], ['entries', 0, 'notice'], ['entries', 0, 'step'],
      ['entries', 1, 'text'],
      ['entries', 2, 'kind'], ['entries', 2, 'limitS'], ['entries', 2, 'id'], ['entries', 2, 'selector'],
      ['entries', 3, 'code'], ['entries', 4, 'code'], ['entries', 5, 'maintenance'],
      ['entries', 6, 'kind'], ['entries', 6, 'outcome'],
      ['dropped'], ['stepsOnly'],
    ];
    const goodText = formatLog(good as never);
    expect(leakFindings(goodText)).toEqual([]);
    if (!NAIVE) {
      // The unpoisoned record is a real log, so the variants below are not all the fixed error line.
      expect(goodText).toContain(RUN);
      expect(goodText).toContain('#1 balance (account 1 savings) · failed · otp_timeout');
      expect(goodText).toContain('wait   selector · limit 10s');
    }
    // 2777 sits inside the old wider ranges (order, step, limit up to 9999 or 3600), so a cap that is
    // widened again fails the digit rule here. (A build number may be any integer: it is masked.)
    for (const poison of [POISON.name, POISON.acct, Number(POISON.acct), POISON.amount, Number(POISON.amount), 2777, '2777']) {
      for (const p of paths) {
        const bad = JSON.parse(JSON.stringify(good));
        let o = bad;
        for (const k of p.slice(0, -1)) o = o[k];
        o[p[p.length - 1]] = poison;
        const text = NAIVE ? JSON.stringify(bad) : formatLog(bad);
        expect({ path: p.join('.'), found: leakFindings(text) }).toEqual({ path: p.join('.'), found: [] });
      }
    }
  });

  /** A real engine run over an adapter's synthetic pages, with run ids that are UUIDs. */
  async function engineRun(adapter: typeof hdfcAdapter, host: (c: FakeClock) => FakeHost, login: LoginTarget, answers: { value: string }[] = []): Promise<RefreshEvent[]> {
    const clock = new FakeClock(T0);
    let n = 0;
    const engine = new RefreshEngine({
      host: host(clock),
      adapters: [adapter],
      store: new MemoryRefreshStore(),
      sink: new MemoryResultSink(),
      // With no answer the login stops as otp_timeout; with the OTP it goes on to the accounts.
      prompter: new ScriptedPrompter(clock, answers),
      clock,
      newId: () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`,
    });
    const events: RefreshEvent[] = [];
    await settle(clock, engine.run({ recordDate: '2026-12-12', mode: 'full', logins: [login], onEvent: (e) => events.push(e) }));
    return events;
  }

  const secrets = [SENTINEL.username, SENTINEL.password, SENTINEL.otp];

  it('HDFC through the engine on its fixture pages: no poison, credential or balance in the log', async () => {
    const login = hdfcLogin('hdfc-1', { label: `HDFC - ${POISON.name}`, loginMode: 'auto' });
    const events = await engineRun(hdfcAdapter, (c) => hdfcHost(c, {}, [login.id]), login);
    expect(events.some((e) => e.type === 'diag_page')).toBe(true);
    expect(events.some((e) => e.type === 'diag_wait')).toBe(true);
    const { text } = recordAndFormat(events, poisonedNative, [login], env);
    expect(leakFindings(text, [...secrets, '123456', '2500.5', '7500.25'])).toEqual([]);
    if (NAIVE) return;
    expect(text).toContain('Login 1 · HDFC');
    expect(text).toMatch(/page {3}now\.hdfc\.bank\.in \//);
  });

  it('HDFC past the login: the accounts are read, the FD list never loads, and no balance reaches the log', async () => {
    const login = hdfcLogin('hdfc-1', { label: `HDFC - ${POISON.name}`, loginMode: 'auto' });
    const events = await engineRun(hdfcAdapter, (c) => hdfcHost(c, { fdLoadMs: null }, [login.id]), login, [{ value: SENTINEL.otp }]);
    expect(events.some((e) => e.type === 'account_saved')).toBe(true);
    const { text } = recordAndFormat(events, poisonedNative, [login], env);
    const balances = ['123456.78', '2500.5', '7500.25', '50000', '100000', '1234', '5678', '9012'];
    expect(leakFindings(text, [...secrets, ...balances])).toEqual([]);
    if (NAIVE) return;
    expect(text).toMatch(/#\d+ balance \(account 1 savings\) · done/);
    expect(text).toMatch(/#\d+ fds \(account 1 savings\) · failed/);
  });

  it('PNB through the engine on its fixture pages: no poison, credential or balance in the log', async () => {
    const login = pnbLogin('pnb-1', { label: `PNB - ${POISON.name}` });
    const events = await engineRun(pnbAdapter, (c) => pnbHost(c, {}, [login.id]), login);
    const { text } = recordAndFormat(events, poisonedNative, [login], env);
    expect(leakFindings(text, secrets)).toEqual([]);
    if (NAIVE) return;
    expect(text).toContain('Login 1 · PNB');
  });
});
