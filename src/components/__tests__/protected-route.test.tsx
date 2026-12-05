import { render, screen } from '@testing-library/react';
import { ProtectedRoute, normalizePathname } from '../protected-route';
import { useAuth } from '@/hooks/use-auth';
import { useSupabaseWatchdog } from '@/hooks/use-supabase-watchdog';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { hardNavigate, isNativeApp } from '@/lib/platform';

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
  usePathname: jest.fn(),
  useSearchParams: jest.fn(),
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: jest.fn() }));
jest.mock('@/hooks/use-supabase-watchdog', () => ({ useSupabaseWatchdog: jest.fn() }));
jest.mock('@/components/database-unavailable', () => ({
  DatabaseUnavailable: () => <div>db-unavailable</div>,
}));
jest.mock('@/lib/platform', () => ({ isNativeApp: jest.fn(() => false), hardNavigate: jest.fn() }));

const push = jest.fn();
const replace = jest.fn();
const isNative = isNativeApp as jest.Mock;
const locationReplace = hardNavigate as jest.Mock;

function setup({ path, query = '', user = null as object | null, loading = false }: {
  path: string | null; query?: string; user?: object | null; loading?: boolean;
}) {
  (useRouter as jest.Mock).mockReturnValue({ push, replace });
  (usePathname as jest.Mock).mockReturnValue(path);
  (useSearchParams as jest.Mock).mockReturnValue(new URLSearchParams(query));
  (useAuth as jest.Mock).mockReturnValue({ user, loading });
  (useSupabaseWatchdog as jest.Mock).mockReturnValue(false);
  return render(<ProtectedRoute><div>protected-content</div></ProtectedRoute>);
}

describe('normalizePathname', () => {
  it.each([
    ['/auth/login/', '/auth/login'],
    ['/auth/login', '/auth/login'],
    ['/auth/update-password//', '/auth/update-password'],
    ['/', '/'],
    ['', '/'],
    [null, '/'],
  ])('%p -> %p', (input, expected) => {
    expect(normalizePathname(input as string | null)).toBe(expected);
  });
});

describe('ProtectedRoute', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each(['/auth/login', '/auth/login/', '/auth/update-password'])(
    'never renders protected content without a user, even under %p (Capacitor serves the root page for any path)',
    (path) => {
      setup({ path });
      expect(screen.queryByText('protected-content')).not.toBeInTheDocument();
      expect(push).toHaveBeenCalledWith('/auth/login');
    },
  );

  it('sends an unauthenticated visitor on / to the login page', () => {
    setup({ path: '/' });
    expect(push).toHaveBeenCalledWith('/auth/login');
    expect(screen.queryByText('protected-content')).not.toBeInTheDocument();
  });

  it('routes a password-reset callback (?code=) on / to update-password', () => {
    setup({ path: '/', query: 'code=abc' });
    expect(replace).toHaveBeenCalledWith('/auth/update-password');
    expect(push).not.toHaveBeenCalled();
  });

  it('routes the reset callback when the root path arrives with extra slashes', () => {
    setup({ path: '//', query: 'code=abc' });
    expect(replace).toHaveBeenCalledWith('/auth/update-password');
  });

  it('renders protected content for a signed-in user', () => {
    setup({ path: '/', user: { id: 'u1' } });
    expect(screen.getByText('protected-content')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it('does not redirect while auth is still loading', () => {
    setup({ path: '/', loading: true });
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByText('protected-content')).not.toBeInTheDocument();
  });

  describe('inside the Android app', () => {
    beforeEach(() => isNative.mockReturnValue(true));
    afterEach(() => isNative.mockReturnValue(false));

    it('hard-loads the exported login file when the root page was served for another path', () => {
      setup({ path: '/auth/login' });
      expect(locationReplace).toHaveBeenCalledWith('/auth/login.html');
      expect(push).not.toHaveBeenCalled();
      expect(screen.queryByText('protected-content')).not.toBeInTheDocument();
    });

    it('uses a normal client push on the root path', () => {
      setup({ path: '/' });
      expect(push).toHaveBeenCalledWith('/auth/login');
      expect(locationReplace).not.toHaveBeenCalled();
    });
  });
});
