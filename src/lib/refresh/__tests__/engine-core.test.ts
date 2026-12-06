import { exampleAdapter } from '../adapters/example';
import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';
import { exampleLogin, SENTINEL } from '../testing/scenario';

blockNetwork();

const D = 'https://bank.example';
const M = 'https://m.bank.example';

describe('RefreshEngine: full refresh', () => {
  it('logs in through CAPTCHA and OTP and reads every account on the desktop site', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(r.sink.saves).toEqual([
      {
        runId: summary.runId,
        bankLoginId: 'login-1',
        accountId: 'login-1-acc-1234',
        balance: 123456.78,
        fds: [
          { linkedLast4: '1234', principal: 50000, maturityDate: '2027-03-15' },
          { linkedLast4: '1234', principal: 100000, maturityDate: '2027-12-01' },
        ],
      },
      { runId: summary.runId, bankLoginId: 'login-1', accountId: 'login-1-acc-5678', balance: -2500, fds: undefined },
    ]);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['captcha', 'otp']);
    const stored = await r.store.listSteps(summary.runId);
    expect(stored.every((s) => s.status === 'done')).toBe(true);
    expect((await r.store.getRun(summary.runId))?.status).toBe('done');
  });

  it('adapts to the mobile site, where the CAPTCHA sits in the login form', async () => {
    const r = rig({ scenario: { layout: 'mobile' }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(r.host.currentUrl.startsWith(M)).toBe(true);
    expect(r.sink.saves[0]).toMatchObject({ balance: 123456.78, fds: [{ principal: 50000 }, { principal: 100000 }] });
    const fills = r.host.log.filter((a) => a.op === 'fill').map((a) => (a as { selector: string }).selector);
    expect(fills).toEqual(['input[name="uid"]', 'input[name="pwd"]', 'input[name="cap"]', 'input[name="otp"]']);
  });

  it('follows the bank into a new tab after login', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, newTabAfterLogin: true } });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.log.some((a) => a.op === 'focusWindow')).toBe(true);
    expect(r.events.some((e) => e.type === 'action' && e.description === 'Switch to the new bank tab')).toBe(true);
  });

  it('keeps accounts read before a later failure, and ends partial', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, missingPages: [`${D}/app/deposits`] } });
    const summary = await r.run();
    expect(summary.status).toBe('partial');
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)', 'balance:5678=done']);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance, s.fds])).toEqual([
      ['login-1-acc-1234', 123456.78, undefined],
      ['login-1-acc-5678', -2500, undefined],
    ]);
    expect(summary.retryableStepIds).toEqual([summary.steps[2].id]);
    // The balance read after the failed FD read recovered to the home page first.
    expect(r.events.some((e) => e.type === 'action' && e.description === 'Open Example Bank home')).toBe(true);
  });

  it('retry failed only re-runs the failed steps and their login', async () => {
    const first = rig({ scenario: { captcha: false, otp: false, missingPages: [`${D}/app/deposits`] } });
    const partial = await first.run();
    const second = rig({ scenario: { captcha: false, otp: false }, store: first.store, clock: first.clock });
    const retry = await second.run({ mode: 'retry_failed', parentRunId: partial.runId });
    expect(retry.status).toBe('done');
    expect(retry.parentRunId).toBe(partial.runId);
    expect(stepCodes(retry)).toEqual(['login=done', 'fds:1234=done']);
    expect(retry.steps[1].retryOf).toBe(partial.steps[2].id);
    expect(second.sink.saves).toEqual([
      { runId: retry.runId, bankLoginId: 'login-1', accountId: 'login-1-acc-1234', balance: undefined, fds: expect.any(Array) },
    ]);
    expect((await first.store.getRun(retry.runId))?.mode).toBe('retry_failed');
  });

  it('refuses retry_failed without a known parent run', async () => {
    const r = rig();
    await expect(r.run({ mode: 'retry_failed' })).rejects.toThrow('parentRunId');
    await expect(r.run({ mode: 'retry_failed', parentRunId: 'nope' })).rejects.toThrow('parent run not found');
  });

  it('fails an unrecognized page as layout_changed and skips that login\'s reads', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, landing: '/maintenance' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(layout_changed)',
      'balance:1234=skipped(login_failed)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
    ]);
    expect(r.sink.saves).toEqual([]);
  });

  it('stops at a page off the bank\'s origins before filling anything there', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, redirects: { [`${D}/login`]: 'https://evil.example/login' } } });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('unexpected_origin');
    expect(r.host.log.filter((a) => a.op === 'fill')).toEqual([]);
  });

  it('gives up after a few adapter navigations when navigation goes nowhere', async () => {
    // Each round asks for a new URL of a page that asks again: stopped at MAX_NAVIGATES_PER_STEP (3),
    // before the round cap (a click that changes nothing is stopped by the no-progress check:
    // engine-fd-details.test.ts, R7).
    let n = 0;
    const stuck = {
      ...exampleAdapter,
      next: (goal: Parameters<typeof exampleAdapter.next>[0], page: Parameters<typeof exampleAdapter.next>[1], c: Parameters<typeof exampleAdapter.next>[2]) =>
        goal.kind === 'login' ? exampleAdapter.next(goal, page, c) : { type: 'navigate' as const, url: `${D}/app/home?n=${++n}`, label: 'Home' },
    };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: stuck, options: { maxRoundsPerStep: 5 } });
    const summary = await r.run();
    expect(stepCodes(summary).slice(1)).toEqual([
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    // Three navigations per step, three read steps (the round cap of 5 is not reached).
    expect(r.host.log.filter((a) => a.op === 'navigate' && a.url.startsWith(`${D}/app/home?n=`))).toHaveLength(9);
  });

  it('never loads the same URL twice in one search (single-use bank links)', async () => {
    const stuck = {
      ...exampleAdapter,
      next: (goal: Parameters<typeof exampleAdapter.next>[0], page: Parameters<typeof exampleAdapter.next>[1], c: Parameters<typeof exampleAdapter.next>[2]) =>
        goal.kind === 'login' ? exampleAdapter.next(goal, page, c) : { type: 'navigate' as const, url: `${D}/app/home`, label: 'Home' },
    };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: stuck });
    const summary = await r.run();
    expect(stepCodes(summary).slice(1).every((c) => c.endsWith('failed(layout_changed)'))).toBe(true);
    expect(r.host.log.filter((a) => a.op === 'navigate' && a.url === `${D}/app/home`)).toHaveLength(3);
  });

  it('the round cap still applies below the navigation cap', async () => {
    let n = 0;
    const stuck = {
      ...exampleAdapter,
      next: (goal: Parameters<typeof exampleAdapter.next>[0], page: Parameters<typeof exampleAdapter.next>[1], c: Parameters<typeof exampleAdapter.next>[2]) =>
        goal.kind === 'login' ? exampleAdapter.next(goal, page, c) : { type: 'navigate' as const, url: `${D}/app/home?n=${++n}`, label: 'Home' },
    };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: stuck, options: { maxRoundsPerStep: 2 } });
    const summary = await r.run();
    expect(stepCodes(summary).slice(1).every((c) => c.endsWith('failed(layout_changed)'))).toBe(true);
    expect(r.host.log.filter((a) => a.op === 'navigate' && a.url.startsWith(`${D}/app/home?n=`))).toHaveLength(6);
  });

  it('fails a login whose bank has no adapter', async () => {
    const r = rig({ logins: [exampleLogin('login-1', { bank: 'NOPE' })] });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(no_adapter)');
  });

  it('pauses 5 seconds between banks', async () => {
    const r = rig({ scenario: { captcha: false, otp: false }, logins: [exampleLogin('login-1'), exampleLogin('login-2')] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const firstEnd = Math.max(...summary.steps.filter((s) => s.bankLoginId === 'login-1').map((s) => s.finishedAt ?? 0));
    const secondStart = summary.steps.find((s) => s.bankLoginId === 'login-2' && s.kind === 'login')!.startedAt!;
    expect(secondStart - firstEnd).toBeGreaterThanOrEqual(5000);
  });

  it('cancels cleanly while waiting for the user', async () => {
    const ac = new AbortController();
    const r = rig({ answers: [{ never: true }] });
    const done = r.run({ signal: ac.signal });
    // Let the engine reach the CAPTCHA prompt, then cancel.
    for (let i = 0; i < 50 && r.prompter.requests.length === 0; i++) await new Promise((res) => setTimeout(res, 0));
    ac.abort();
    const summary = await done;
    expect(summary.status).toBe('cancelled');
    expect(stepCodes(summary)).toEqual([
      'login=failed(cancelled)',
      'balance:1234=skipped(cancelled)',
      'fds:1234=skipped(cancelled)',
      'balance:5678=skipped(cancelled)',
    ]);
  });
});
