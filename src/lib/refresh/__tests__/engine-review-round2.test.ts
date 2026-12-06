/**
 * One test (or more) per finding of the adversarial review round 2
 * (code-review.md, G1-G14). Each reproduces the reported trigger.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { BankAdapter } from '../adapter';
import { exampleAdapter } from '../adapters/example';
import { RefreshStoreError } from '../engine';
import { MemoryRefreshStore } from '../storage';
import { loadFixtureSet, missingFixtures, undeclaredFixtures, checkFixture } from '../testing/fixture-harness';
import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';
import { exampleLogin, SENTINEL } from '../testing/scenario';

blockNetwork();

const D = 'https://bank.example';
const MODAL = '<div role="dialog" data-modal="reset-password">Please reset your password!<button id="modal-close">Close</button></div>';

describe('G1: a security prompt drawn into the page after the read stops the action', () => {
  it('the host refuses the click the engine chose, and the next read stops the run', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    let armed = true;
    const balanceRunning = () =>
      r.events.some((e) => e.type === 'step_changed' && e.step.kind === 'balance' && e.step.status === 'running');
    r.host.onSnapshot = (snap) => {
      // The balance step's read of home, after which it picks "click Accounts": the modal appears now.
      if (armed && snap.url === `${D}/app/home` && balanceRunning()) {
        armed = false;
        r.host.pageOverlay(MODAL); // same document, no reload
      }
    };
    const summary = await r.run();
    expect(summary.steps[1].errorCode).toBe('security_prompt');
    expect(r.host.log.find((a) => a.op === 'refused')).toMatchObject({ selector: 'a#nav-accounts' });
    expect(r.host.clicks()).toEqual(['#login-btn']);
    expect(r.host.log.some((a) => a.op === 'refused')).toBe(true);
    expect(r.host.currentUrl).toBe(`${D}/app/home`);
  });
});

describe('G2: the bank page navigates between the engine\'s read and its action', () => {
  it('the host refuses, so the OTP is not typed or submitted a second time', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ value: SENTINEL.otp }] });
    let otpReads = 0;
    r.host.onSnapshot = (snap) => {
      // The read right before the fill. The login lock keeps the person's Enter out by now, so the
      // navigation is the page's own (a script or timer of the bank), which the guard must catch.
      if (snap.url === `${D}/login/otp` && ++otpReads === 4) r.host.pageNavigates(`${D}/app/home`, 2000);
    };
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.log.find((a) => a.op === 'refused')).toMatchObject({ selector: '#otp' });
    expect(r.host.log.filter((a) => a.op === 'fill' && a.selector === '#otp')).toEqual([]);
    expect(r.host.clicks()).not.toContain('#otp-submit');
  });
});

describe('G3: a bank that checks the OTP by XHR before it navigates', () => {
  it('is given time and not taken for a wrong OTP', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ value: SENTINEL.otp }] });
    (r.host as unknown as { cfg: { clicks: Record<string, Record<string, unknown>> } }).cfg.clicks[`${D}/login/otp`]['#otp-submit'] = {
      goto: `${D}/app/home`,
      afterMs: 4000,
    };
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.clicks().filter((c) => c === '#otp-submit')).toHaveLength(1);
  });
});

describe('G4: Resend OTP on the bank page is not a submission', () => {
  it('asks again within the same window and logs in', async () => {
    const r = rig({
      scenario: { captcha: false },
      answers: [{ onPage: () => r.host.userNavigate(`${D}/login/otp?r=1`) }, { value: SENTINEL.otp }],
    });
    (r.host as unknown as { cfg: { clicks: Record<string, Record<string, unknown>> } }).cfg.clicks[`${D}/login/otp?r=1`] = {
      '#otp-submit': { goto: `${D}/app/home` },
    };
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const otps = r.prompter.requests.filter((q) => q.kind === 'otp');
    expect(otps.map((q) => q.attempt)).toEqual([1, 1]);
    expect(new Set(otps.map((q) => q.deadline)).size).toBe(1);
  });
});

describe('G5: the security-prompt stop is on record even when the cap cannot be saved', () => {
  it('records the failed login step and tells the UI before the cap write fails', async () => {
    const store = new MemoryRefreshStore();
    store.setLoginPolicy = async () => {
      throw new Error('down');
    };
    const r = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' }, store });
    await expect(r.run()).rejects.toBeInstanceOf(RefreshStoreError);
    const run = r.events[0] as { runId: string };
    const steps = await store.listSteps(run.runId);
    expect(steps[0]).toMatchObject({ status: 'failed', errorCode: 'security_prompt' });
    const lowered = r.events.findIndex((e) => e.type === 'login_mode_lowered');
    expect(lowered).toBeGreaterThan(-1);
  });
});

describe('G6: user_types sees the security prompt from the URL alone', () => {
  it('stops as security_prompt, not as a timeout, without reading the page', async () => {
    const r = rig({ scenario: { captcha: false, otp: false }, logins: [exampleLogin('login-1', { loginMode: 'user_types' })] });
    void r.clock.sleep(20_000).then(() => r.host.userNavigate(`${D}/app/welcome`));
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('security_prompt');
    expect(r.host.log.filter((a) => a.op === 'snapshot' || a.op === 'click' || a.op === 'fill')).toEqual([]);
    expect(await r.store.getLoginPolicy('login-1')).toMatchObject({ modeCap: 'user_types' });
  });
});

describe('G7: every adapter file runs the full fixture harness', () => {
  const dir = path.join(__dirname, '..', 'adapters');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const name = file.replace(/\.ts$/, '');
    it(`${name}: covered, declared and read correctly`, () => {
      const mod = require(path.join(dir, file)) as Record<string, unknown>;
      const adapters = Object.values(mod).filter(
        (v): v is BankAdapter => typeof v === 'object' && v !== null && 'classify' in v && 'bank' in v,
      );
      expect(adapters).toHaveLength(1);
      const set = loadFixtureSet(path.join(__dirname, '..', '__fixtures__', name));
      expect(missingFixtures(adapters[0], set)).toEqual([]);
      expect(undeclaredFixtures(adapters[0], set)).toEqual([]);
      expect(set.fixtures.flatMap((f) => checkFixture(adapters[0], f))).toEqual([]);
    });
  }
});

describe('G9: a cancel during a prompt closes it in the UI', () => {
  it('emits needs_user_cleared(cancelled)', async () => {
    const ac = new AbortController();
    const r = rig({ answers: [{ never: true }] });
    const done = r.run({ signal: ac.signal });
    for (let i = 0; i < 50 && r.prompter.requests.length === 0; i++) await new Promise((res) => setTimeout(res, 0));
    ac.abort();
    await done;
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'needs_user_cleared', outcome: 'cancelled' }));
  });
});

describe('G10: retry needs a parent run of the same day', () => {
  it('refuses yesterday\'s run', async () => {
    const first = rig({ scenario: { captcha: false, otp: false, missingPages: [`${D}/app/deposits`] } });
    const partial = await first.run();
    const second = rig({ scenario: { captcha: false, otp: false }, store: first.store, clock: first.clock });
    await expect(second.run({ mode: 'retry_failed', parentRunId: partial.runId, recordDate: '2026-12-06' })).rejects.toThrow(
      'parent run is for another day',
    );
  });
});

describe('G13: tabs', () => {
  it('does not leave a tab that shows the security prompt for a new bank tab', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    let armed = true;
    r.host.onSnapshot = (snap) => {
      if (armed && snap.url === `${D}/app/home`) {
        armed = false;
        r.host.pageOverlay(MODAL);
        r.host.pageOpensWindow(`${D}/app/accounts`);
      }
    };
    const summary = await r.run();
    expect(summary.steps[1].errorCode).toBe('security_prompt');
    expect(r.host.log.filter((a) => a.op === 'focusWindow')).toEqual([]);
  });

  it('returns to the bank tab when a popup that had focus closes itself', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    const host = r.host as unknown as { wins: Array<{ id: string }>; focusedId: string };
    let done = false;
    r.host.onSnapshot = (snap) => {
      if (!done && snap.url === `${D}/app/accounts`) {
        done = true;
        host.focusedId = 'gone'; // the focused popup closed
      }
    };
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.events.some((e) => e.type === 'action' && e.description === 'Return to the bank tab')).toBe(true);
  });
});

describe('G14: adapter labels shown to the user are plain fixed text', () => {
  it('replaces a label that looks like page content', async () => {
    type NextArgs = Parameters<typeof exampleAdapter.next>;
    const chatty = {
      ...exampleAdapter,
      next: (g: NextArgs[0], p: NextArgs[1], c: NextArgs[2]) => {
        const n = exampleAdapter.next(g, p, c);
        return n.type === 'click' ? { ...n, label: `Accounts of ${'A'.repeat(50)} <b>` } : n;
      },
    };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: chatty });
    await r.run();
    const descriptions = r.events.filter((e) => e.type === 'action').map((e) => (e as { description: string }).description);
    expect(descriptions).toContain('Click "page control"');
    expect(descriptions.join('|')).not.toContain('<b>');
  });
});

describe('cooldown and step codes stay intact', () => {
  it('a full refresh still runs end to end', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    expect(stepCodes(await r.run())).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
  });
});
