/**
 * The Capacitor host's side of a bank's maintenance pages (BankAdapter.maintenancePages): it
 * hands them to native with the session's origins, maps native BANK_MAINTENANCE to
 * BankMaintenanceError, and passes a window's maintenance mark (never a URL) through windows().
 * A fake plugin over a FakeHost; no network.
 */
import { exampleAdapter } from '../../adapters/example';
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { BankMaintenanceError } from '../../host';
import { FakeHost, fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

function setup(maintenanceRedirects: string[] = []) {
  const clock = new FakeClock();
  const fake = new FakeHost({ pages: {}, maintenanceRedirects, secrets: fixedSecrets({}), clock });
  const plugin = new FakeBankWebViewPlugin(fake);
  const host = new CapacitorRefreshHost({ plugin, adapters: [pnbAdapter, exampleAdapter], secrets: fixedSecrets({}), clock });
  return { plugin, host };
}

describe('CapacitorRefreshHost: bank maintenance pages', () => {
  it("opens PNB's session with its origins and its maintenance page", async () => {
    const { plugin, host } = setup();
    await host.navigate(pnbAdapter.loginUrl, null);
    expect(JSON.parse(plugin.calls[0].json)).toEqual({
      origins: [...pnbAdapter.origins],
      maintenancePages: ['https://netbanking.netpnb.com/error/MaintenancePage.html'],
    });
  });

  it('sends no maintenancePages for a bank that declares none', async () => {
    const { plugin, host } = setup();
    await host.navigate('https://bank.example/login', null);
    expect(JSON.parse(plugin.calls[0].json)).toEqual({ origins: [...exampleAdapter.origins] });
  });

  it("reports a window native marked, and refuses a read there as BankMaintenanceError", async () => {
    const { host } = setup([pnbAdapter.loginUrl]);
    await host.navigate(pnbAdapter.loginUrl, null);
    const wins = await host.windows();
    expect(wins).toHaveLength(1);
    expect(wins[0].maintenance).toBe(true);
    await expect(host.snapshot()).rejects.toBeInstanceOf(BankMaintenanceError);
  });

  it('leaves the mark out for an ordinary window', async () => {
    const { host } = setup();
    await host.navigate(pnbAdapter.loginUrl, null);
    expect(Object.keys((await host.windows())[0])).not.toContain('maintenance');
  });

  it('maps a native BANK_MAINTENANCE rejection, never its message', async () => {
    const { plugin, host } = setup();
    await host.navigate(pnbAdapter.loginUrl, null);
    plugin.failNext.snapshot = 'BANK_MAINTENANCE';
    await expect(host.snapshot()).rejects.toBeInstanceOf(BankMaintenanceError);
  });
});
