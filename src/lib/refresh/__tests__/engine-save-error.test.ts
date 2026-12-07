import * as prompter from '../prompter';
import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';

blockNetwork();

/** A sink that refuses every save with `err`. */
function refusing(r: ReturnType<typeof rig>, err: () => unknown) {
  r.sink.saveAccount = async () => {
    throw err();
  };
}

describe('RefreshEngine: why a save failed', () => {
  it('stores the reason a sink gives (SaveError) on every step of the account', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    refusing(r, () => new prompter.SaveError('save_no_match'));
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(save_no_match)',
      'fds:1234=failed(save_no_match)',
      'balance:5678=failed(save_no_match)',
    ]);
    const stored = await r.store.listSteps(summary.runId);
    expect(stored.filter((s) => s.kind !== 'login').map((s) => s.errorCode)).toEqual(['save_no_match', 'save_no_match', 'save_no_match']);
  });

  it('stores save_failed for any other error, whatever code it carries', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    refusing(r, () => Object.assign(new Error('boom'), { code: 'otp_wrong' }));
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(save_failed)',
      'fds:1234=failed(save_failed)',
      'balance:5678=failed(save_failed)',
    ]);
  });

  it('accepts only save reasons in a SaveError', () => {
    expect(() => new prompter.SaveError('otp_wrong' as never)).toThrow();
  });
});
