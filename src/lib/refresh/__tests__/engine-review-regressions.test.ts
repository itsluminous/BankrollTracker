/**
 * One test (or more) per finding of the adversarial review round 1
 * (code-review.md). Each reproduces the reported trigger.
 */
import { exampleAdapter } from '../adapters/example';
import { isActionable, RefreshStoreError } from '../engine';
import { MemoryRefreshStore } from '../storage';
import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';
import { exampleLogin, SENTINEL, tapWhenFilled } from '../testing/scenario';
import type { FdRead } from '../types';

blockNetwork();

const D = 'https://bank.example';
const M = 'https://m.bank.example';
const fills = (log: Array<{ op: string; selector?: string }>, sel: string) => log.filter((a) => a.op === 'fill' && a.selector === sel).length;
const clicksOf = (clicks: string[], sel: string) => clicks.filter((c) => c === sel).length;

describe('F1: autofill with a CAPTCHA does not loop on a notice that was already there', () => {
  it('mobile: the user types a wrong CAPTCHA once, then the right one', async () => {
    const r = rig({ scenario: { layout: 'mobile' }, logins: [exampleLogin('login-1', { loginMode: 'autofill' })], answers: [{ value: SENTINEL.otp }] });
    let tries = 0;
    const person = (): void => {
      void r.clock.sleep(2000).then(() => {
        if (r.host.currentUrl.startsWith(`${M}/login`) && !r.host.currentUrl.includes('otp') && r.host.hasFilledFields()) {
          r.host.userType('input[name="cap"]', tries++ === 0 ? 'WRONG' : SENTINEL.captcha);
          r.host.userClick('button.m-submit');
        } else if (r.host.currentUrl === `${M}/login/otp` && r.host.hasFilledFields()) {
          r.host.userClick('button.m-otp-go');
        }
        person();
      });
    };
    person();
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(tries).toBe(2);
    // Credentials typed once per login page load (the first page and the wrong-CAPTCHA page), never in a loop.
    expect(fills(r.host.log, 'input[name="uid"]')).toBe(2);
    expect(fills(r.host.log, 'input[name="pwd"]')).toBe(2);
    // autofill: the engine taps nothing on the login pages; its only clicks are the Accounts/Deposits tabs afterwards.
    expect(r.host.clicks().filter((c) => !c.startsWith('button[data-tab='))).toEqual([]);
  });

  it('desktop: two CAPTCHA answers in the app, the user taps Continue each time', async () => {
    const r = rig({
      logins: [exampleLogin('login-1', { loginMode: 'autofill' })],
      answers: [{ value: 'AAAA' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }],
    });
    tapWhenFilled(r.clock, r.host, ['#login-btn', '#captcha-submit', '#otp-submit']);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(r.prompter.requests.map((q) => `${q.kind}#${q.attempt}`)).toEqual(['captcha#1', 'captcha#2', 'otp#1']);
    expect(r.host.clicks().filter((c) => !c.startsWith('a#nav-'))).toEqual([]);
  });
});

describe('F2: a wrong OTP entered on the bank page is caught and never followed by a second submit', () => {
  it('desktop: the bank shows its wrong-OTP page', async () => {
    const r = rig({
      scenario: { captcha: false },
      answers: [{ value: SENTINEL.otp, onPage: () => r.host.userNavigate(`${D}/login/otp?e=1`) }, { value: SENTINEL.otp }],
    });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('otp_wrong');
    expect(clicksOf(r.host.clicks(), '#otp-submit')).toBe(0);
    expect(fills(r.host.log, '#otp')).toBe(0);
  });

  it('mobile: the bank re-shows the same OTP page with no notice', async () => {
    const r = rig({
      scenario: { layout: 'mobile' },
      answers: [{ value: SENTINEL.captcha }, { onPage: () => r.host.userNavigate(`${M}/login/otp`) }, { value: SENTINEL.otp }],
    });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('otp_wrong');
    expect(clicksOf(r.host.clicks(), 'button.m-otp-go')).toBe(0);
  });
});

describe('F3: after a security prompt nothing else runs and the page is left as it is', () => {
  it('skips the rest of the run, including a second login at the same bank', async () => {
    const r = rig({
      scenario: { captcha: false, otp: false, landing: '/app/welcome' },
      logins: [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Sita' })],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(security_prompt)',
      'balance:1234=skipped(security_prompt)',
      'fds:1234=skipped(security_prompt)',
      'balance:5678=skipped(security_prompt)',
      'login=skipped(security_prompt)',
      'balance:1234=skipped(security_prompt)',
      'fds:1234=skipped(security_prompt)',
      'balance:5678=skipped(security_prompt)',
    ]);
    const promptAt = r.host.log.findIndex((a) => a.op === 'snapshot' && a.url === `${D}/app/welcome`);
    expect(r.host.log.slice(promptAt).every((a) => a.op === 'snapshot' || a.op === 'waitFor')).toBe(true);
    expect(r.host.currentUrl).toBe(`${D}/app/welcome`);
    expect(r.host.log.filter((a) => a.op === 'navigate')).toHaveLength(1);
  });
});

describe('F4: a credential is typed only on the page the engine checked', () => {
  it('a redirect to another site between the username and the password stops before the password', async () => {
    let passwordResolved = 0;
    const r = rig({
      scenario: {
        captcha: false,
        otp: false,
        onResolve: (field) => {
          if (field === 'password') passwordResolved++;
          if (field === 'username') r.host.userNavigate('https://evil.example/login');
        },
      },
    });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('unexpected_origin');
    expect(passwordResolved).toBe(0);
    expect(r.host.log.some((a) => a.op === 'fill' && a.url.startsWith('https://evil.example'))).toBe(false);
  });
});

describe('F5: accidental Enter while the page is still loading', () => {
  it('waits for the navigation the user started, then types and clicks nothing', async () => {
    const r = rig({
      scenario: { captcha: false },
      answers: [{ value: SENTINEL.otp, onPage: () => r.host.userSubmits(`${D}/app/home`, 3000) }],
    });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(fills(r.host.log, '#otp')).toBe(0);
    expect(clicksOf(r.host.clicks(), '#otp-submit')).toBe(0);
  });
});

describe('F7: new tabs', () => {
  it('waits for a new bank tab that opens on about:blank', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, newTabAfterLogin: true, newTabDelayMs: 2000 } });
    const summary = await r.run();
    expect(summary.status).toBe('done');
  });

  it('leaves a tab on another site alone', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    void r.clock.sleep(1).then(() => r.host.pageOpensWindow('https://ads.example/offer'));
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.log.filter((a) => a.op === 'focusWindow')).toEqual([]);
  });
});

describe('F8: store failures', () => {
  it('retries a failed write and carries on', async () => {
    const store = new MemoryRefreshStore();
    const real = store.updateStep.bind(store);
    let failOnce = true;
    store.updateStep = async (id, patch) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('network blip');
      }
      return real(id, patch);
    };
    const r = rig({ scenario: { captcha: false, otp: false }, store });
    const summary = await r.run();
    expect(summary.status).toBe('done');
  });

  it('stops the run, still reports it finished, and logs in nowhere else when the cap cannot be saved', async () => {
    const store = new MemoryRefreshStore();
    store.setLoginPolicy = async () => {
      throw new Error('down');
    };
    const r = rig({
      scenario: { captcha: false, otp: false, landing: '/app/welcome' },
      logins: [exampleLogin('login-1'), exampleLogin('login-2')],
      store,
    });
    await expect(r.run()).rejects.toBeInstanceOf(RefreshStoreError);
    expect(r.events[r.events.length - 1].type).toBe('run_finished');
    expect(r.host.log.filter((a) => a.op === 'navigate')).toHaveLength(1);
  });
});

describe('F9: only known FD fields reach the result sink', () => {
  it('drops extra keys an adapter returns and refuses a malformed FD', async () => {
    const leaky = {
      ...exampleAdapter,
      extractFds: (...args: Parameters<typeof exampleAdapter.extractFds>) =>
        exampleAdapter.extractFds(...args).map((f) => ({ ...f, raw: '<tr>row html</tr>', linkedLast4: f.linkedLast4 + ' x' }) as FdRead),
    };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: leaky });
    await r.run();
    expect(JSON.stringify(r.sink.saves)).not.toContain('row html');
    expect(r.sink.saves[0].fds).toEqual([
      { principal: 50000, maturityDate: '2027-03-15' },
      { principal: 100000, maturityDate: '2027-12-01' },
    ]);

    const broken = {
      ...exampleAdapter,
      extractFds: () => [{ principal: 1, maturityDate: 'soon' }] as FdRead[],
    };
    const r2 = rig({ scenario: { captcha: false, otp: false }, adapter: broken });
    const s2 = await r2.run();
    expect(s2.steps[2].errorCode).toBe('layout_changed');
  });
});

describe('F12: only a showing, enabled control is acted on', () => {
  const el = (html: string) => new DOMParser().parseFromString(html, 'text/html').querySelector('#x')!;
  it.each([
    ['<button id="x">Go</button>', true],
    ['<button id="x" disabled>Go</button>', false],
    ['<button id="x" aria-disabled="true">Go</button>', false],
    ['<button id="x" hidden>Go</button>', false],
    ['<div style="display: none"><button id="x">Go</button></div>', false],
    ['<button id="x" style="visibility:hidden">Go</button>', false],
    ['<fieldset disabled><button id="x">Go</button></fieldset>', false],
    ['<div inert><button id="x">Go</button></div>', false],
  ])('%s -> %s', (html, ok) => {
    expect(isActionable(el(html))).toBe(ok);
  });
});
