import type { RefreshEvent } from '../events';
import { blockNetwork } from '../testing/network-guard';
import { rig } from '../testing/rig';
import { exampleLogin, SENTINEL } from '../testing/scenario';

blockNetwork();

const D = 'https://bank.example';

describe('RefreshEngine: events for the silent-observer Refresh dialog', () => {
  it('emits a stream that drives the stepper, the prompts and the end summary', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    const types = r.events.map((e) => e.type);

    expect(types[0]).toBe('run_started');
    expect(types[types.length - 1]).toBe('run_finished');
    const started = r.events[0] as Extract<RefreshEvent, { type: 'run_started' }>;
    expect(started.steps.map((s) => `${s.kind}:${s.accountLast4 ?? '-'}:${s.status}`)).toEqual([
      'login:-:pending',
      'balance:1234:pending',
      'fds:1234:pending',
      'balance:5678:pending',
    ]);
    expect(started.steps[0].bankLabel).toBe('Example - Ravi');

    // The bank page is shown at the start and never hidden.
    expect(r.events.filter((e) => e.type === 'bank_page')).toEqual([expect.objectContaining({ visible: true })]);
    expect(r.host.log.filter((a) => a.op === 'setVisible')).toEqual([{ op: 'setVisible', visible: true }]);

    // What automation did, in plain words, for the user watching.
    const actions = r.events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);
    expect(actions).toEqual([
      'Open Example Bank login page',
      'Fill username',
      'Fill password',
      'Submit login',
      'Fill CAPTCHA',
      'Submit CAPTCHA',
      'Fill OTP',
      'Submit OTP',
      'Click "Accounts"',
      'Click "Deposits"',
      'Click "Accounts"',
    ]);

    const asks = r.events.filter((e) => e.type === 'needs_user');
    expect(asks).toEqual([
      expect.objectContaining({ kind: 'captcha', inApp: true, image: expect.objectContaining({ mime: 'image/png' }) }),
      expect.objectContaining({ kind: 'otp', inApp: true }),
    ]);
    expect(r.events.filter((e) => e.type === 'account_saved')).toEqual([
      expect.objectContaining({ last4: '1234', balance: 123456.78, fdCount: 2 }),
      expect.objectContaining({ last4: '5678', balance: -2500 }),
    ]);

    expect(summary.counts).toEqual({ total: 4, done: 4, failed: 0, skipped: 0 });
    expect(summary.retryableStepIds).toEqual([]);
    expect(summary.accounts).toEqual([
      expect.objectContaining({ last4: '1234', kind: 'savings', balance: 123456.78, fdCount: 2, fdTotal: 150000, saved: true }),
      expect.objectContaining({ last4: '5678', kind: 'current', balance: -2500, fdCount: null, fdTotal: null, saved: true }),
    ]);
    expect((r.events[r.events.length - 1] as Extract<RefreshEvent, { type: 'run_finished' }>).summary).toEqual(summary);
  });

  it('keeps going when the UI listener throws', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    const summary = await r.run({
      onEvent: () => {
        throw new Error('UI bug');
      },
    });
    expect(summary.status).toBe('done');
  });
});

describe('RefreshEngine: no secret reaches events, storage, results, errors or the console', () => {
  it('holds across successful, wrong-code, timeout and security-prompt runs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));
    const blobs: string[] = [];
    const scenarios = [
      rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] }),
      rig({ answers: [{ value: SENTINEL.captcha }, { value: `${SENTINEL.otp}9` }] }),
      rig({ answers: [{ value: `${SENTINEL.captcha}X` }, { value: SENTINEL.captcha }, { never: true }] }),
      rig({ scenario: { layout: 'mobile' }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] }),
      rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } }),
      rig({ scenario: { captcha: false, otp: false }, logins: [exampleLogin('login-1', { loginMode: 'autofill' })] }),
    ];
    for (const r of scenarios) {
      void r.clock.sleep(30_000).then(() => {
        if (r.host.currentUrl === `${D}/login`) r.host.userNavigate(`${D}/app/home`);
      });
      let caught: unknown = null;
      const summary = await r.run().catch((e) => {
        caught = e;
        return null;
      });
      blobs.push(
        JSON.stringify(r.events),
        r.store.dump(),
        JSON.stringify(r.sink.saves),
        JSON.stringify(summary),
        JSON.stringify(r.host.log),
        JSON.stringify(r.prompter.requests),
        String(caught),
      );
    }
    blobs.push(JSON.stringify(spies.map((s) => s.mock.calls)));
    spies.forEach((s) => s.mockRestore());

    const all = blobs.join('\n');
    for (const secret of [SENTINEL.username, SENTINEL.password, SENTINEL.otp, SENTINEL.captcha]) {
      expect(all).not.toContain(secret);
    }
    // No page HTML or full bank URL in what the UI or the store sees.
    const uiAndStore = blobs.filter((_, i) => i % 7 !== 4).join('\n');
    expect(uiAndStore).not.toMatch(/<html|<form|<div|reset your password/i);
    expect(uiAndStore).not.toMatch(/https:\/\/(m\.)?bank\.example\//);
  });
});
