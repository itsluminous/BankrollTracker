/**
 * A PNB login the bank refused must not have its password submitted again by
 * a later run: PNB warns it locks the User ID after 3 invalid attempts, and a
 * retry run used to start with a fresh CAPTCHA budget (up to 4 password
 * submits in two runs). SYNTHETIC PNB pages on a fake host; no network.
 */
import { pnbAdapter } from '../adapters/pnb';
import { adapterRig } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { pnbLogin, pnbHost, SEL, type PnbScenario } from '../testing/pnb-scenario';
import { SENTINEL, type Answer } from '../testing/scenario';
import type { FakeHost } from '../testing/fake-host';

blockNetwork();

function pnbRig(o: { scenario?: PnbScenario; answers?: Answer[] } = {}) {
  const login = pnbLogin();
  return adapterRig({ adapter: pnbAdapter, host: (c) => pnbHost(c, o.scenario, [login.id]), logins: [login], answers: o.answers });
}

const passwordFills = (host: FakeHost) => host.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === SEL.password).length;
const loginSubmits = (host: FakeHost) => host.clicks().filter((s) => s === SEL.loginSubmit).length;

/** Answers a second run would use if it ran the login again: a right CAPTCHA and OTP. */
const RETRY_ANSWERS: Answer[] = [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }];

const CASES: Array<[string, { scenario?: PnbScenario; answers: Answer[] }]> = [
  ['login_rejected', { scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] }],
  ['captcha_wrong', { answers: [{ value: 'AAAA' }, { value: 'BBBB' }] }],
  ['locked', { scenario: { lockOnSubmit: true }, answers: [{ value: SENTINEL.captcha }] }],
];

describe.each(CASES)('PNB login refused as %s', (code, setup) => {
  it('"Retry failed only" does not submit the password again', async () => {
    const r = pnbRig({ scenario: setup.scenario, answers: [...setup.answers, ...RETRY_ANSWERS] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: code });
    const fillsBefore = passwordFills(r.host);
    const submitsBefore = loginSubmits(r.host);

    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });

    expect(passwordFills(r.host) - fillsBefore).toBe(0);
    expect(loginSubmits(r.host) - submitsBefore).toBe(0);
    expect(retry.steps[0]).toMatchObject({ kind: 'login', status: 'skipped', errorCode: 'login_blocked' });
  });

  it('"Full refresh" does not submit the password again either', async () => {
    const r = pnbRig({ scenario: setup.scenario, answers: [...setup.answers, ...RETRY_ANSWERS] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ status: 'failed', errorCode: code });
    const fillsBefore = passwordFills(r.host);

    const full = await r.run({ mode: 'full' });

    expect(passwordFills(r.host) - fillsBefore).toBe(0);
    expect(full.steps[0]).toMatchObject({ kind: 'login', status: 'skipped', errorCode: 'login_blocked' });
  });
});

describe('PNB password submits are counted across a run and its retries', () => {
  it('one refused submit then a CAPTCHA timeout leaves the retry one submit, never two (limit 3, so at most 2 in total)', async () => {
    // Run 1: a wrong CAPTCHA (one password submit), then no answer for 5 minutes.
    const r = pnbRig({ answers: [{ value: 'AAAA' }, { never: true }, { value: 'BBBB' }, { value: 'CCCC' }] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ status: 'failed', errorCode: 'captcha_timeout' });
    expect(loginSubmits(r.host)).toBe(1);

    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'failed', errorCode: 'captcha_wrong' });
    expect(loginSubmits(r.host)).toBe(2);
    const retryPrompts = r.prompter.requests.slice(2);
    expect(retryPrompts.map((q) => [q.attempt, q.maxAttempts])).toEqual([[1, 1]]);
  });
});
