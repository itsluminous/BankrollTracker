import { fireEvent, render, screen } from '@testing-library/react';
import '@/lib/i18n';
import en from '../../locales/en/translation.json';
import hi from '../../locales/hi/translation.json';
import { DashboardHeader } from '../dashboard-header';

describe('DashboardHeader', () => {
  it('shows the Trend switch with its label on wide screens', () => {
    const onViewChange = jest.fn();
    render(<DashboardHeader view="dashboard" onViewChange={onViewChange} isMobile={false} menu={<span>menu</span>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Trend' }));
    expect(onViewChange).toHaveBeenCalledWith('trend');
    expect(screen.getByText('menu')).toBeInTheDocument();
  });

  it('makes the switch a named square icon on phones', () => {
    const onViewChange = jest.fn();
    render(<DashboardHeader view="trend" onViewChange={onViewChange} isMobile menu={null} />);
    const button = screen.getByRole('button', { name: 'Dashboard' });
    expect(button).toHaveClass('w-10');
    expect(button).not.toHaveTextContent('Dashboard');
    fireEvent.click(button);
    expect(onViewChange).toHaveBeenCalledWith('dashboard');
  });

  it('has the 3-dot button names in both languages', () => {
    for (const lang of [en, hi]) {
      expect(lang.bankroll.more).toBeTruthy();
      expect(lang.bankroll.moreWithStatus).toContain('{{status}}');
    }
  });
});
