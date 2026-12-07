import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRefreshStore } from '@/lib/refresh';
import { exampleLogin } from '@/lib/refresh/testing/scenario';
import { pump, testDeps } from '@/lib/refresh-ui/testing/test-deps';
import '@/lib/i18n';
import { HeaderMenu } from '../header-menu';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const trigger = () => document.querySelector('button[data-badge]') as HTMLButtonElement;
const badgeDot = () => trigger().querySelector('[data-testid="menu-badge"]');

/** Opens the menu from the keyboard, the way Radix opens it on Enter. */
async function openMenu() {
  trigger().focus();
  await act(async () => {
    fireEvent.keyDown(trigger(), { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 0));
  });
  return screen.getByRole('menu');
}

/** Chooses a menu row and lets the menu close and hand focus back. */
async function choose(item: HTMLElement) {
  await act(async () => {
    fireEvent.click(item);
    await new Promise((r) => setTimeout(r, 0));
  });
  await flush();
}

describe('HeaderMenu', () => {
  it('names the 3-dot button and lists Refresh, Settings and Logout in order', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const button = screen.getByRole('button', { name: 'More' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(badgeDot()).toBeNull();
    // Nothing of the menu is in the header until it opens.
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();

    const menu = await openMenu();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Refresh balances', 'Settings', 'Logout']);
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
    expect(items[1]).toHaveAttribute('href', '/settings');
  });

  it('moves through the rows with the arrow keys', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    const items = within(menu).getAllByRole('menuitem');
    // Enter opens the menu on its first row.
    expect(items[0]).toHaveFocus();
    const press = (el: HTMLElement, key: string) =>
      act(async () => {
        fireEvent.keyDown(el, { key });
        await new Promise((r) => setTimeout(r, 0));
      });
    await press(items[0], 'ArrowDown');
    expect(items[1]).toHaveFocus();
    await press(items[1], 'ArrowDown');
    expect(items[2]).toHaveFocus();
    await act(async () => {
      fireEvent.keyDown(items[2], { key: 'Escape' });
      await new Promise((r) => setTimeout(r, 0));
    });
    await flush();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('closes the menu when Settings is chosen', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    // In the browser Next's Link cancels the click to navigate client-side, and a cancelled click
    // makes Radix skip its own close-on-select. Cancel it here the same way.
    const cancel = (e: Event) => e.preventDefault();
    document.addEventListener('click', cancel, true);
    try {
      await choose(within(menu).getByRole('menuitem', { name: 'Settings' }));
    } finally {
      document.removeEventListener('click', cancel, true);
    }
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('logs out from the Logout row', async () => {
    const onLogout = jest.fn();
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={onLogout} />);
    await flush();
    const menu = await openMenu();
    await choose(within(menu).getByRole('menuitem', { name: 'Logout' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens the Refresh dialog from the Refresh row, outside the closed menu', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    const focusTarget = jest.spyOn(trigger(), 'focus');
    await choose(within(menu).getByRole('menuitem', { name: 'Refresh balances' }));
    // The dialog opens after the menu has handed focus back to the 3-dot button.
    expect(focusTarget).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByText('Refresh runs in the Android app')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The menu can open again once the dialog is gone.
    expect(within(await openMenu()).getAllByRole('menuitem')).toHaveLength(3);
  });

  it('carries the running, needs-you and partly-failed badge on the 3 dots and names it in the Refresh row', async () => {
    const store = new MemoryRefreshStore();
    // Two logins: the pause between banks shows "running", each OTP wait shows "needs you".
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ store, logins, scenario: { captcha: false } });
    const { unmount } = render(<HeaderMenu deps={deps} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    await choose(within(await openMenu()).getByRole('menuitem', { name: 'Refresh balances' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      await new Promise((r) => setTimeout(r, 0));
    });

    const seen = new Map<string, { name: string | null; dot: string | null }>();
    const watch = () => {
      const b = trigger().dataset.badge ?? '';
      if (!seen.has(b)) seen.set(b, { name: trigger().getAttribute('aria-label'), dot: badgeDot()?.className ?? null });
    };
    watch();
    await pump(deps.clock, () => trigger().dataset.badge === 'needs_you', watch);
    expect(trigger()).toHaveAccessibleName('More (Refresh needs you)');
    expect(badgeDot()?.className).toContain('bg-primary');

    // The full-screen refresh view is up; hide it, then come back to it from the menu row.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hide the bank page. The refresh keeps going.' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByRole('button', { name: 'Hide the bank page. The refresh keeps going.' })).not.toBeInTheDocument();
    const menu = await openMenu();
    const row = within(menu).getByRole('menuitem', { name: 'Refresh needs you' });
    expect(row.querySelector('svg')?.getAttribute('class')).toContain('text-primary');
    await choose(row);
    expect(screen.getByRole('button', { name: 'Hide the bank page. The refresh keeps going.' })).toBeInTheDocument();

    await pump(deps.clock, () => trigger().dataset.badge === 'partial', watch);
    expect(seen.get('running')).toEqual({
      name: 'More (Refresh running)',
      dot: expect.stringContaining('animate-spin'),
    });
    expect(trigger()).toHaveAccessibleName('More (Last refresh partly failed)');
    expect(badgeDot()?.className).toContain('bg-destructive');
    unmount();

    // A fresh page load reads the partial run from the store for the badge and the row.
    const again = testDeps({ store, logins, clock: deps.clock });
    render(<HeaderMenu deps={again} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    expect(screen.getByRole('button', { name: 'More (Last refresh partly failed)' })).toBeInTheDocument();
    const partialRow = within(await openMenu()).getByRole('menuitem', { name: 'Last refresh partly failed' });
    expect(partialRow.querySelector('svg')?.getAttribute('class')).toContain('text-destructive');
    expect(partialRow.querySelector('.bg-destructive')).not.toBeNull();
  }, 30_000);
});
