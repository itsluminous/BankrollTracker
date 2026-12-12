/** @jest-environment node */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PATH_WORDS, pagePath } from '@/lib/refresh/page-path';
import { actionText, ADAPTER_LABELS, BANK_HOSTS, ENGINE_PHRASES, pageText } from '../allowlist';
import { formatLog, runOutcome } from '../format';
import type { LogEntry, LogRecord } from '../record';
import { bindLogsToUser, clearLogs, dropOldest, LOG_KEY_PREFIX, LOG_OWNER_KEY, MAX_LOG_BYTES, MAX_LOG_ENTRIES, MAX_LOG_RUNS, RefreshLogStore, withinLimits } from '../store';
import { DiagnosticsRecorder } from '../recorder';
import { maintenancePnbEvents, memoryKeyValueStorage, partialHdfcEvents, record, SAMPLE_LOGINS, sampleStore, stoppedHdfcEvents } from '../testing/samples';

const ROOT = path.join(__dirname, '..', '..', '..');
const HDFC = ['https://now.hdfc.bank.in'];
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 12, 6, 0, 0);

describe('path rule', () => {
  it('keeps the bank host and fixed path words, never the query, fragment or ;params', () => {
    expect(pagePath('https://now.hdfc.bank.in/retail-app/?code=X&state=Y#frag', HDFC)).toBe('now.hdfc.bank.in /retail-app/');
    expect(pagePath('https://now.hdfc.bank.in/auth/realms/retail/protocol/openid-connect/auth?client_id=x', HDFC)).toBe(
      'now.hdfc.bank.in /auth/realms/retail/protocol/openid-connect/auth',
    );
    expect(pagePath('https://now.hdfc.bank.in/retail-app/select-context;jsessionid=abc/next', HDFC)).toBe('now.hdfc.bank.in /retail-app/select-context');
  });

  it('keeps only listed path words: any other segment is *, whatever its shape', () => {
    expect(pagePath('https://now.hdfc.bank.in/a/50100123454321/b', HDFC)).toBe('now.hdfc.bank.in /*/*/*');
    expect(pagePath('https://now.hdfc.bank.in/u/someone@example.com/x', HDFC)).toBe('now.hdfc.bank.in /*/*/*');
    expect(pagePath('https://now.hdfc.bank.in/acc123/x1y2/9z', HDFC)).toBe('now.hdfc.bank.in /*/*/*');
    expect(pagePath('https://now.hdfc.bank.in/R%C3%A9sum%C3%A9/a', HDFC)).toBe('now.hdfc.bank.in /*/*');
    // Letters-only names, ids and tokens look like path words but are not listed.
    expect(pagePath('https://now.hdfc.bank.in/users/ravikumar/home', HDFC)).toBe('now.hdfc.bank.in /*/*/*');
    expect(pagePath('https://now.hdfc.bank.in/retail-app/profile/Ravi.Kumar', HDFC)).toBe('now.hdfc.bank.in /retail-app/*/*');
    expect(pagePath('https://now.hdfc.bank.in/s/dGhpc0lzQVNlc3Npb24tVG9rZW4/dashboard', HDFC)).toBe('now.hdfc.bank.in /*/*/dashboard');
    expect(pagePath('https://now.hdfc.bank.in/c/CUST98/x', HDFC)).toBe('now.hdfc.bank.in /*/*/*');
  });

  it('keeps at most 7 segments', () => {
    expect(pagePath('https://now.hdfc.bank.in/retail-app/a/b/c/d/e/f/g/h', HDFC)).toBe('now.hdfc.bank.in /retail-app/*/*/*/*/*/*');
  });

  it('never names a site outside the adapter origins, or any of its path, and only https', () => {
    expect(pagePath('https://evil.example/Ravi-Kumar/S3cret.pw?y=1', HDFC)).toBe('(other site)');
    expect(pagePath('https://netbanking.netpnb.com/error/MaintenancePage.html?x=1', ['https://iretail.pnb.bank.in'])).toBe('(other site)');
    expect(pagePath('http://now.hdfc.bank.in/x', HDFC)).toBe('(other scheme)');
    expect(pagePath('about:blank', HDFC)).toBe('about:blank');
    expect(pagePath('not a url', HDFC)).toBe('(not a URL)');
  });

  it("the recorder's check accepts what the rule makes and nothing else", () => {
    for (const u of ['https://now.hdfc.bank.in/retail-app/', 'https://evil.example/x', 'https://now.hdfc.bank.in/a/50100123454321/b']) {
      expect(pageText(pagePath(u, HDFC))).toBe(pagePath(u, HDFC));
    }
    expect(pageText('now.hdfc.bank.in /a/50100123454321')).toBeNull();
    expect(pageText('now.hdfc.bank.in /users/ravikumar')).toBeNull();
    expect(pageText('(other site) /Ravi-Kumar')).toBeNull();
    expect(pageText('evil.example /x')).toBeNull();
    expect(pageText('now.hdfc.bank.in /x?code=1')).toBeNull();
    expect(pageText('Welcome Ravi')).toBeNull();
  });
});

describe('path word list', () => {
  // Every bank page address the adapters and their recorded fixtures name (not images or other assets).
  const sources = [
    ...['hdfc.ts', 'pnb.ts'].map((f) => path.join(ROOT, 'lib', 'refresh', 'adapters', f)),
    ...['hdfc', 'pnb'].flatMap((b) => ['real.json', 'expected.json'].map((f) => path.join(ROOT, 'lib', 'refresh', '__fixtures__', b, f))),
  ].filter((f) => fs.existsSync(f));
  const named = new Set<string>();
  for (const f of sources) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/https:\/\/([a-z0-9.-]+)(\/[^\s'"`?#;),]*)/g)) {
      if (!BANK_HOSTS.includes(m[1]) || m[2].startsWith('/content/')) continue;
      for (const seg of m[2].split('/')) if (seg && !seg.includes('$')) named.add(seg);
    }
  }

  it('is exactly the path words of the pages hdfc.ts, pnb.ts and their fixtures name', () => {
    expect(named.size).toBeGreaterThan(10);
    expect([...named].sort()).toEqual([...PATH_WORDS].sort());
  });
});

describe('label code list', () => {
  const adapterSource = ['hdfc.ts', 'pnb.ts'].map((f) => fs.readFileSync(path.join(ROOT, 'lib', 'refresh', 'adapters', f), 'utf8')).join('\n');
  const declared = new Set<string>();
  for (const m of adapterSource.matchAll(/\blabel: '([^']+)'/g)) declared.add(m[1]);
  for (const m of adapterSource.matchAll(/\bwaitFor\([^)]*?, '([^']+)'\)/g)) declared.add(m[1]);

  it("is exactly the labels hdfc.ts and pnb.ts give their actions, so a new one is reviewed before it is logged", () => {
    expect([...declared].sort()).toEqual([...ADAPTER_LABELS].sort());
  });

  it("holds every fixed phrase the engine's act() uses", () => {
    const engine = fs.readFileSync(path.join(ROOT, 'lib', 'refresh', 'engine.ts'), 'utf8');
    const fixed = [...engine.matchAll(/this\.act\(ctx, '([^']+)'\)/g)].map((m) => m[1]);
    const labels = [...engine.matchAll(/'(Fill [A-Za-z]+|Submit [A-Za-z]+)'/g)].map((m) => m[1]);
    expect(fixed.length).toBeGreaterThan(2);
    expect([...fixed, ...labels].filter((p) => !ENGINE_PHRASES.includes(p))).toEqual([]);
  });

  it('logs a listed label, and any other as "page control"', () => {
    expect(actionText('Click "Accounts"')).toBe('Click "Accounts"');
    expect(actionText('Wait for Fixed Deposits')).toBe('Wait for Fixed Deposits');
    expect(actionText('Open Account Summary')).toBe('Open Account Summary');
    expect(actionText('Open HDFC login page')).toBe('Open HDFC login page');
    expect(actionText('Click "Pay Ravi 4321"')).toBe('Click page control');
    expect(actionText('Open Ravi')).toBe('Open page control');
    expect(actionText('Wait for 50100123454321')).toBe('Wait for page control');
    expect(actionText('Typed S3cret!pw')).toBe('page control');
    expect(actionText(42)).toBe('page control');
    // Reducing twice gives the same text (a stored record is checked again when read).
    for (const a of ['Click page control', 'Open page control', 'Wait for page control', 'page control']) expect(actionText(a)).toBe(a);
  });

});

function bigRecord(entries: number): LogRecord {
  const { records } = sampleStore(NOW);
  const base = records[0];
  const filler: LogEntry[] = Array.from({ length: entries }, (_, i) => ({ t: 'action', at: base.run.startedAt + i, step: 0, text: 'Fill username' }));
  return { ...base, entries: filler };
}

describe('limits and pruning', () => {
  it('keeps at most 400 entries per run, dropping the oldest first', () => {
    const { record: r } = withinLimits(bigRecord(MAX_LOG_ENTRIES + 50));
    expect(r.entries).toHaveLength(MAX_LOG_ENTRIES);
    expect(r.dropped).toBe(50);
    expect(r.entries[0].at).toBe(bigRecord(1).run.startedAt + 50);
    expect(formatLog(r)).toContain('50 older trace lines were dropped');
  });

  it('keeps a run within 64 KB', () => {
    const r = bigRecord(MAX_LOG_ENTRIES);
    const fat = { ...r, entries: r.entries.map((e) => ({ ...e, t: 'page' as const, page: `now.hdfc.bank.in /${Array(7).fill('openid-connect').join('/')}`, view: 'unknown' as const, notice: null, loading: false })) } as LogRecord;
    const { json, record: cut } = withinLimits(fat);
    expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(MAX_LOG_BYTES);
    expect(cut.dropped).toBeGreaterThan(0);
  });

  it('removes runs older than 10 days and keeps the newest 20', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    for (let i = 0; i < 25; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      record(store, stoppedHdfcEvents(NOW - i * 60 * 60 * 1000, id));
    }
    record(store, maintenancePnbEvents(NOW - 11 * DAY, '11111111-0000-4000-8000-000000000000'));
    const kept = store.list();
    expect(kept).toHaveLength(MAX_LOG_RUNS);
    expect(kept[0].run.id).toBe('00000000-0000-4000-8000-000000000000');
    expect(kept.map((r) => r.run.startedAt)).toEqual([...kept.map((r) => r.run.startedAt)].sort((a, b) => b - a));
    expect([...storage.map.keys()].filter((k) => k.startsWith(LOG_KEY_PREFIX))).toHaveLength(MAX_LOG_RUNS);
    expect(store.get('11111111-0000-4000-8000-000000000000')).toBeNull();
  });

  it('removes a run older than 10 days even when fewer than 20 are kept', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    record(store, stoppedHdfcEvents(NOW - 10 * DAY - 60_000, '00000000-0000-4000-8000-0000000000a1'));
    record(store, stoppedHdfcEvents(NOW - 10 * DAY + 60 * 60 * 1000, '00000000-0000-4000-8000-0000000000a2'));
    expect(store.list().map((r) => r.run.id)).toEqual(['00000000-0000-4000-8000-0000000000a2']);
  });

  it('does not count a run being recorded toward the 20, so a refresh that ends done costs no log', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    for (let i = 0; i < MAX_LOG_RUNS; i++) record(store, stoppedHdfcEvents(NOW - (i + 1) * 60 * 60 * 1000, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
    const live = '00000000-0000-4000-8000-0000000000ff';
    const rec = new DiagnosticsRecorder({ store, logins: SAMPLE_LOGINS, env: { platform: 'Android app' }, now: () => NOW, schedule: () => () => undefined });
    const ev = stoppedHdfcEvents(NOW, live);
    for (const e of ev.slice(0, -1)) rec.onEvent(e); // started, not finished
    rec.flush();
    expect(store.list()).toHaveLength(MAX_LOG_RUNS + 1);
    const last = ev[ev.length - 1] as Extract<(typeof ev)[number], { type: 'run_finished' }>;
    rec.onEvent({ ...last, summary: { ...last.summary, status: 'done', steps: last.summary.steps.map((x) => ({ ...x, status: 'done' as const, errorCode: null })) } });
    rec.dispose();
    expect(store.list()).toHaveLength(MAX_LOG_RUNS);
    expect(store.get(live)).toBeNull();
  });

  it('when trimming, drops lines of steps that ended done before the lines of the step that failed', () => {
    const { records } = sampleStore(NOW);
    const r = records.find((x) => x.steps.some((s) => s.status === 'done') && x.steps.some((s) => s.status !== 'done'))!;
    const done = r.steps.find((s) => s.status === 'done')!.order;
    const other = r.steps.find((s) => s.status !== 'done')!.order;
    const at = r.run.startedAt;
    const rec: LogRecord = {
      ...r,
      entries: [
        ...Array.from({ length: 5 }, (_, i) => ({ t: 'action' as const, at: at + i, step: other, text: 'Fill username' })),
        ...Array.from({ length: 5 }, (_, i) => ({ t: 'action' as const, at: at + 10 + i, step: done, text: 'Fill username' })),
      ],
    };
    const cut = dropOldest(rec, 5);
    expect(cut.entries.map((e) => e.step)).toEqual(Array(5).fill(other));
    expect(cut.dropped).toBe(rec.dropped + 5);
  });

  it('drops a key that does not hold a valid record, and leaves other keys alone', () => {
    const storage = memoryKeyValueStorage();
    storage.setItem(`${LOG_KEY_PREFIX}junk`, '{not json');
    storage.setItem(`${LOG_KEY_PREFIX}00000000-0000-4000-8000-000000000001`, JSON.stringify({ v: 2 }));
    storage.setItem('bankroll.theme', 'dark');
    new RefreshLogStore(storage, () => NOW).list();
    expect([...storage.map.keys()]).toEqual(['bankroll.theme']);
  });

  it('makes room by dropping older runs when storage is full', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    record(store, stoppedHdfcEvents(NOW - 3 * DAY, '00000000-0000-4000-8000-00000000000a'));
    const set = storage.setItem.bind(storage);
    let fail = 1;
    storage.setItem = (k, v) => {
      if (fail-- > 0) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      set(k, v);
    };
    record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000b'));
    expect(store.list().map((r) => r.run.id)).toEqual(['00000000-0000-4000-8000-00000000000b']);
  });

  it('deletes no other log when a write fails for any reason but a full store', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    record(store, stoppedHdfcEvents(NOW - 3 * DAY, '00000000-0000-4000-8000-00000000000a'));
    const set = storage.setItem.bind(storage);
    storage.setItem = (k, v) => {
      if (k.endsWith('0b')) throw new Error('SecurityError');
      set(k, v);
    };
    record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000b'));
    expect(store.list().map((r) => r.run.id)).toEqual(['00000000-0000-4000-8000-00000000000a']);
  });

  it('never throws out of save, even when storage cannot be listed', () => {
    const storage = memoryKeyValueStorage();
    Object.defineProperty(storage, 'length', { get: () => { throw new Error('denied'); } });
    const store = new RefreshLogStore(storage, () => NOW);
    expect(() => record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000c'))).not.toThrow();
    expect(store.list()).toEqual([]);
  });

  it("keeps the device's logs to one user: removed when another user signs in, or by clearLogs on sign-out", () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    bindLogsToUser(storage, 'user-a');
    record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000d'));
    bindLogsToUser(storage, 'user-a');
    expect(store.list()).toHaveLength(1);
    bindLogsToUser(storage, 'user-b');
    expect(store.list()).toHaveLength(0);
    expect(storage.getItem(LOG_OWNER_KEY)).toBe('user-b');
    record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000e'));
    clearLogs(storage);
    expect(store.list()).toHaveLength(0);
    expect(storage.getItem(LOG_OWNER_KEY)).toBeNull();
  });

  it('removes logs with no owner mark at the first sign-in, since nothing says whose they are', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    record(store, stoppedHdfcEvents(NOW, '00000000-0000-4000-8000-00000000000f'));
    // No owner yet, logs present: they cannot be shown to whoever signs in.
    bindLogsToUser(storage, 'user-a');
    expect(store.list()).toHaveLength(0);
  });
});

describe('recorder', () => {
  it('keeps a run that did not finish and removes one that ended done', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    const events = partialHdfcEvents(NOW - DAY);
    record(store, events);
    expect(store.list()).toHaveLength(1);
    const last = events[events.length - 1] as Extract<(typeof events)[number], { type: 'run_finished' }>;
    const done = events.slice(0, -1).concat({ ...last, summary: { ...last.summary, status: 'done', steps: last.summary.steps.map((s) => ({ ...s, status: 'done' as const, errorCode: null })) } });
    record(store, done);
    expect(store.list()).toHaveLength(0);
  });

  it('writes the log the mockup shows for a stopped HDFC login', () => {
    const { store } = sampleStore(NOW);
    const r = store.list().find((x) => x.logins[0].bank === 'HDFC' && x.run.status === 'cancelled')!;
    const text = formatLog(r);
    expect(runOutcome(r)).toBe('stopped');
    expect(text).toContain('Login 1 · HDFC · mode auto (set auto)');
    expect(text).toContain('#0 login · failed · cancelled');
    expect(text).toContain('wait   selector · limit 10s · met after 1s');
    expect(text).not.toContain('#password-step');
    expect(text).toContain('wait   idle · limit 15s · timed out after 15s');
    expect(text).toContain('person login asked');
    expect(text).toContain('person login cancelled');
    expect(text).toContain('#3 balance (account 2 current) · skipped · cancelled · not started');
    expect(text).toContain('Network at the end: online · 4g');
  });

  it('prints no 4-digit number but ids, dates, times and versions: a large screen and many dropped lines', () => {
    const { records } = sampleStore(NOW);
    const r = { ...records[0], env: { ...records[0].env, layout: 'desktop' as const, width: 1280, height: 800, orientation: 'landscape' as const }, dropped: 12_000 };
    const text = formatLog(r);
    expect(text).toContain('desktop large landscape');
    expect(text).toContain('Over 999 older trace lines were dropped');
    expect(text).not.toMatch(/1280|12000/);
  });

  it('names the maintenance code and the reason for a PNB maintenance redirect', () => {
    const { store } = sampleStore(NOW);
    const r = store.list().find((x) => x.logins[0].bank === 'PNB')!;
    const text = formatLog(r);
    expect(runOutcome(r)).toBe('failed');
    expect(text).toContain('native BANK_MAINTENANCE');
    expect(text).toContain("The bank's internet banking is down for maintenance");
  });

  it('drops an idle wait met within a second (the settle after every action)', () => {
    const storage = memoryKeyValueStorage();
    const store = new RefreshLogStore(storage, () => NOW);
    const ev = stoppedHdfcEvents(NOW - DAY);
    const at = ev[3].at;
    const runId = ev[0].runId;
    const extra = [
      { type: 'diag_wait' as const, at, runId, stepId: 'st0', waitId: 50, phase: 'start' as const, kind: 'idle' as const, selector: null, timeoutMs: 15_000 },
      { type: 'diag_wait' as const, at: at + 300, runId, stepId: 'st0', waitId: 50, phase: 'end' as const, kind: 'idle' as const, selector: null, timeoutMs: 15_000, met: true },
    ];
    record(store, [...ev.slice(0, 4), ...extra, ...ev.slice(4)]);
    const r = store.list()[0];
    expect(r.entries.filter((e) => e.t === 'wait' && e.id === 50)).toEqual([]);
  });
});

describe('native side', () => {
  it('passes on only the fixed facts of the bank page events', async () => {
    const { listenBankPageEvents } = await import('../native');
    const fns = new Map<string, (d: Record<string, unknown>) => void>();
    const removed: string[] = [];
    const stop = listenBankPageEvents(
      { addListener: async (name, fn) => (fns.set(name, fn), { remove: async () => void removed.push(name) }) },
      (e) => got.push(e),
    );
    const got: unknown[] = [];
    fns.get('netError')!({ windowId: 'w1', code: -8, description: 'net::ERR https://x/?q=1' });
    fns.get('navigationBlocked')!({ windowId: 'w1', maintenance: true, url: 'https://x' });
    fns.get('rendererGone')!({ windowId: 'w1' });
    expect(got).toEqual([{ type: 'netError', code: -8 }, { type: 'navigationBlocked', maintenance: true }, { type: 'rendererGone' }]);
    stop();
    await new Promise((r) => setTimeout(r, 0));
    expect(removed.sort()).toEqual(['navigationBlocked', 'netError', 'rendererGone']);
  });

  it('keeps only version numbers and API levels from the device facts', async () => {
    const { nativeEnv } = await import('../native');
    const env = await nativeEnv({
      info: async () => ({ version: '0.1.15', build: 16, android: '14', sdk: 34, webview: '131.0.6778.135', model: 'Pixel 7' }),
      shareText: async () => undefined,
    } as never);
    expect(env).toEqual({ version: '0.1.15', build: 16, android: '14', sdk: 34, webview: '131.0.6778.135' });
    expect(await nativeEnv({ info: async () => ({ version: 'Pixel 7', build: -1, sdk: 3000 }), shareText: async () => undefined })).toEqual({});
  });
});
