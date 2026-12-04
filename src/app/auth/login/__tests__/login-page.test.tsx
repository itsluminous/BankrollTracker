import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LoginPage from '@/app/auth/login/page';
import { supabase } from '@/lib/supabase';
import { getPasswordResetRedirect } from '@/lib/auth-redirect';

const mockToast = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
jest.mock('@/lib/auth-redirect', () => ({ getPasswordResetRedirect: jest.fn() }));
jest.mock('@/lib/supabase', () => ({
  supabase: { auth: { resetPasswordForEmail: jest.fn(), signInWithPassword: jest.fn(), signUp: jest.fn() } },
}));

const resetPasswordForEmail = supabase.auth.resetPasswordForEmail as jest.Mock;
const redirect = getPasswordResetRedirect as jest.Mock;

function requestReset() {
  render(<LoginPage />);
  fireEvent.change(screen.getByLabelText('login.emailLabel'), { target: { value: 'a@example.com' } });
  fireEvent.click(screen.getByText('login.forgotPasswordButton'));
}

describe('LoginPage forgot password', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sends the reset email with the configured redirect', async () => {
    redirect.mockReturnValue('https://my-balance-tracker.vercel.app');
    resetPasswordForEmail.mockResolvedValue({ error: null });
    requestReset();
    await waitFor(() => expect(resetPasswordForEmail).toHaveBeenCalledWith('a@example.com', {
      redirectTo: 'https://my-balance-tracker.vercel.app',
    }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'login.passwordResetTitle' })));
  });

  it('refuses the reset and calls nothing when no redirect is available', async () => {
    redirect.mockReturnValue(null);
    requestReset();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
      description: 'login.passwordResetUnavailable',
      variant: 'destructive',
    })));
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });
});
