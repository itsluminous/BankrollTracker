import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BankLogo, BankNameWithLogo } from '../bank-logo';

describe('BankLogo', () => {
  it.each([
    ['PNB', '/bank-logos/pnb.svg'],
    ['HDFC', '/bank-logos/hdfc.svg'],
    ['SBI', '/bank-logos/sbi.svg'],
    ['ICICI', '/bank-logos/icici.svg'],
    ['Axis Bank', '/bank-logos/axis.svg'],
  ])('shows the bundled logo for %s with the bank name as alt text', (bank, src) => {
    render(<BankLogo bankName={bank} />);
    const img = screen.getByRole('img', { name: bank });
    expect(img.tagName).toBe('IMG');
    expect(img).toHaveAttribute('src', src);
    expect(screen.getByTestId('bank-logo')).toHaveAttribute('data-bank-logo', src);
  });

  it.each(['Others', 'Some Co-op Bank', ''])('shows the neutral building for %p', (bank) => {
    const { container } = render(<BankLogo bankName={bank} />);
    expect(screen.getByTestId('others-logo')).toBeInTheDocument();
    expect(screen.getByTestId('bank-logo')).toHaveAttribute('data-bank-logo', 'fallback');
    expect(container.querySelector('img')).toBeNull();
  });

  it('labels the fallback with the bank name', () => {
    render(<BankLogo bankName="Others" />);
    expect(screen.getByRole('img', { name: 'Others' })).toHaveAttribute('data-testid', 'others-logo');
  });

  it('falls back to the building when the logo file does not load', () => {
    render(<BankLogo bankName="PNB" />);
    fireEvent.error(screen.getByRole('img', { name: 'PNB' }));
    expect(screen.getByTestId('others-logo')).toBeInTheDocument();
    expect(screen.getByTestId('bank-logo')).toHaveAttribute('data-bank-logo', 'fallback');
  });

  it('has a small size for pickers and keeps the caller class', () => {
    render(<BankLogo bankName="PNB" size="sm" className="extra" />);
    expect(screen.getByTestId('bank-logo')).toHaveClass('h-5', 'w-5', 'extra', 'bg-white');
  });
});

describe('BankNameWithLogo', () => {
  it('puts the small logo before the name', () => {
    render(<BankNameWithLogo bankName="HDFC" />);
    expect(screen.getByRole('img', { name: 'HDFC' })).toHaveAttribute('src', '/bank-logos/hdfc.svg');
    expect(screen.getByText('HDFC')).toBeInTheDocument();
    expect(screen.getByTestId('bank-logo')).toHaveClass('h-5');
  });
});
