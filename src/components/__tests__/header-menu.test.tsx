import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRefreshStore } from '@/lib/refresh';
import { exampleLogin } from '@/lib/refresh/testing/scenario';
import { pump, testDeps } from '@/lib/refresh-ui/testing/test-deps';
import '@/lib/i18n';
import en from '../../locales/en/translation.json';
import hi from '../../locales/hi/translation.json';
import { clearPageThemeChoice, THEME_STORAGE_KEY } from '@/lib/theme';
import { HeaderMenu } from '../header-menu';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

beforeEach(() => {
  localStorage.clear();
  clearPageThemeChoice(window);
  document.documentElement.className = '';
  window.matchMedia = jest.fn((q: string) => ({
    media: q,
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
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
    // The Theme row sits between Settings and the separator before Logout.
    const theme = within(menu).getByRole('group', { name: 'Theme' });
    expect(items[1].compareDocumentPosition(theme) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(theme.compareDocumentPosition(within(menu).getByRole('separator')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    // Down from Settings reaches the three theme buttons, then Logout.
    const radios = within(menu).getAllByRole('menuitemradio');
    await press(items[1], 'ArrowDown');
    expect(radios[0]).toHaveFocus();
    await press(radios[0], 'ArrowDown');
    await press(radios[1], 'ArrowDown');
    expect(radios[2]).toHaveFocus();
    await press(radios[2], 'ArrowDown');
    expect(items[2]).toHaveFocus();
    await act(async () => {
      fireEvent.keyDown(items[2], { key: 'Escape' });
      await new Promise((r) => setTimeout(r, 0));
    });
    await flush();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('switches the theme from the Theme row and keeps the menu open', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    const radio = (name: string) => within(menu).getByRole('menuitemradio', { name });
    const system = 'System (follow the phone or browser)';
    expect(within(menu).getAllByRole('menuitemradio').map((r) => r.getAttribute('aria-label'))).toEqual([system, 'Light', 'Dark']);
    expect(radio(system)).toHaveAttribute('aria-checked', 'true');

    await choose(radio('Dark'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(radio('Dark')).toHaveAttribute('aria-checked', 'true');
    expect(radio(system)).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    await choose(radio('Light'));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    await choose(radio(system));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(radio(system)).toHaveAttribute('aria-checked', 'true');
  });

  it('moves along the Theme row with Left and Right, and finds a button by typing its name', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    const radios = within(menu).getAllByRole('menuitemradio');
    const press = (el: HTMLElement, key: string) =>
      act(async () => {
        fireEvent.keyDown(el, { key });
        await new Promise((r) => setTimeout(r, 0));
      });
    act(() => radios[0].focus());
    await press(radios[0], 'ArrowRight');
    expect(radios[1]).toHaveFocus();
    await press(radios[1], 'ArrowRight');
    expect(radios[2]).toHaveFocus();
    await press(radios[2], 'ArrowRight');
    expect(radios[2]).toHaveFocus();
    await press(radios[2], 'ArrowLeft');
    expect(radios[1]).toHaveFocus();
    expect(radios[1]).toHaveAttribute('data-highlighted');
    expect(radios[0]).not.toHaveAttribute('data-highlighted');
    // Typeahead: "d" reaches Dark (the buttons carry their names as the text Radix matches).
    await press(radios[1], 'd');
    expect(radios[2]).toHaveFocus();
  });

  it('shows a stored choice as pressed', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    expect(within(menu).getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
  });

  it('closes the menu when Settings is chosen', async () => {
    render(<HeaderMenu deps={testDeps({ web: true })} onAddByHand={() => undefined} onLogout={() => undefined} />);
    await flush();
    const menu = await openMenu();
    await choose(within(menu).getByRole('menuitem', { name: 'Settings' }));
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
    // Focus is put back on the 3-dot button as the menu closes, not left on a row that is gone.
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

  it('has the 3-dot button names in both languages', () => {
    for (const lang of [en, hi]) {
      expect(lang.bankroll.more).toBeTruthy();
      expect(lang.bankroll.moreWithStatus).toContain('{{status}}');
      for (const key of ['theme', 'themeSystem', 'themeLight', 'themeDark'] as const) expect(lang.bankroll[key]).toBeTruthy();
    }
  });
});
