import * as React from 'react';
import { render } from '@testing-library/react';
import { takeUnknownLink } from '@/lib/app-links/arrival';
import NotFound from '../not-found';

const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: mockReplace }) }));

it('sends an unknown path to the dashboard with the unknown-link notice, showing only a loading skeleton', () => {
  window.sessionStorage.clear();
  const { container } = render(<NotFound />);
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(takeUnknownLink()).toBe(true);
  expect(container.textContent).toBe('');
});
