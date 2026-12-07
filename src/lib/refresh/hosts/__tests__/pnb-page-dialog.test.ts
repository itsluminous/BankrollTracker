/**
 * A dialog the native side leaves to the person (PAGE_DIALOG: any alert that is not a bank's known
 * notice, and every confirm or prompt) ends the login: the step that met it fails as page_dialog,
 * the login's remaining steps are skipped with that code, and what was read already is kept. Before
 * this, it was a generic host_error and the next steps still ran against the refused window. Over
 * the Capacitor host and the fake plugin, on the synthetic PNB pages; no browser, no network.
 */
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { pnbHost, pnbLogin, SEL } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

/** Native marks the window once the app clicks `after`: every later call on it is refused PAGE_DIALOG. */
async function runWithDialogAfter(after: string) {
  const clock = new FakeClock();
  const login = pnbLogin();
  const plugin = new FakeBankWebViewPlugin(pnbHost(clock, {}, [login.id]));
  let dialog = false;
  let refused = 0;
  const p = plugin as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const m of ['snapshot', 'click', 'fill', 'navigate', 'captureRect', 'waitIdle', 'waitSelector', 'waitFilled']) {
    const orig = p[m].bind(plugin);
    p[m] = async (...a: unknown[]) => {
      if (dialog) {
        refused++;
        throw Object.assign(new Error('PAGE_DIALOG'), { code: 'PAGE_DIALOG' });
      }
      const r = await orig(...a);
      if (m === 'click' && (a[0] as { selector?: string })?.selector === after) dialog = true;
      return r;
    };
  }
  const host = new CapacitorRefreshHost({
    plugin,
    adapters: [pnbAdapter],
    secrets: fixedSecrets({ [login.id]: { username: SENTINEL.username, password: SENTINEL.password } }),
    clock,
  });
  const sink = new MemoryResultSink();
  let n = 0;
  const engine = new RefreshEngine({
    host,
    adapters: [pnbAdapter],
    store: new MemoryRefreshStore(),
    sink,
    prompter: new ScriptedPrompter(clock, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]),
    clock,
    newId: () => `pd-${++n}`,
  });
  const summary = await settle(clock, engine.run({ recordDate: '2026-12-07', mode: 'full', logins: [login] }));
  return { summary, sink, refused, dialog };
}

describe('PNB: a dialog native left to the person', () => {
  it('on a deposit page: the FD step fails page_dialog, the next balance is skipped, the read balance is kept', async () => {
    const { summary, sink, dialog, refused } = await runWithDialogAfter(SEL.fdLink(1));
    expect(dialog).toBe(true);
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(page_dialog)', 'balance:5678=skipped(page_dialog)']);
    expect(sink.saves.find((s) => s.accountId === 'pnb-1-acc-1234')?.balance).toBe(123456.78);
    // No logout and nothing else is tried in the refused window after the step that met it.
    expect(refused).toBe(1);
  });

  it('during the login: the login fails page_dialog and every read is skipped with that code', async () => {
    const { summary } = await runWithDialogAfter(SEL.userIdSubmit);
    expect(stepCodes(summary)).toEqual(['login=failed(page_dialog)', 'balance:1234=skipped(page_dialog)', 'fds:1234=skipped(page_dialog)', 'balance:5678=skipped(page_dialog)']);
  });
});
