import { renderHook, act, waitFor } from '@testing-library/react';
import { useBankData } from '../use-bank-data';
import { useAuth } from '../use-auth';
import { supabase } from '@/lib/supabase';
import { DailyRecord } from '@/lib/types';

// Mock dependencies
jest.mock('../use-auth');
jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    lt: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    single: jest.fn(),
    insert: jest.fn().mockReturnThis(),
    delete: jest.fn().mockReturnThis(),
  },
}));

const mockUseAuth = useAuth as jest.Mock;

describe('useBankData', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuth.mockReturnValue({ user: { id: 'test-user' }, loading: false });
  });

  describe('fetchDailyRecords', () => {
    it('should fetch and format daily records', async () => {
      const mockRecords = [
        {
          id: 'rec1',
          record_date: '2024-07-29T00:00:00.000Z',
          accounts: [
            {
              id: 'acc1',
              holder_name: 'Test User',
              bank_name: 'Test Bank',
              account_number: '123',
              balance: 100,
              fixed_deposits: [{ id: 'fd1', principal: 50, maturity_date: '2025-01-01T00:00:00.000Z' }],
            },
          ],
        },
      ];
      (supabase.from('daily_records').select().eq('user_id', 'test-user').order as jest.Mock).mockResolvedValue({ data: mockRecords, error: null });

      const { result } = renderHook(() => useBankData());

      await waitFor(() => {
        expect(result.current.loading).toBe(false);
        expect(Object.keys(result.current.data).length).toBe(1);
        expect(result.current.data['2024-07-29']).toBeDefined();
      });
    });
  });

  describe('reload', () => {
    it('reloads after a refresh save, one at a time, and once more for saves made meanwhile', async () => {
      const order = supabase.from('daily_records').select().eq('user_id', 'test-user').order as jest.Mock;
      order.mockResolvedValue({ data: [], error: null });
      const { result } = renderHook(() => useBankData());
      await waitFor(() => expect(result.current.loading).toBe(false));
      order.mockClear();

      let finish!: () => void;
      order.mockImplementationOnce(() => new Promise((ok) => { finish = () => ok({ data: [], error: null }); }));
      order.mockResolvedValue({ data: [], error: null });
      let first!: Promise<boolean>;
      act(() => {
        first = result.current.reload();
        void result.current.reload();
        void result.current.reload();
      });
      expect(order).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish();
        await first;
      });
      expect(order).toHaveBeenCalledTimes(2);
    });

    it('a reload asked for while one runs resolves only after the pass that includes it', async () => {
      const order = supabase.from('daily_records').select().eq('user_id', 'test-user').order as jest.Mock;
      order.mockResolvedValue({ data: [], error: null });
      const { result } = renderHook(() => useBankData());
      await waitFor(() => expect(result.current.loading).toBe(false));
      order.mockClear();

      let finish!: () => void;
      order.mockImplementationOnce(() => new Promise((ok) => { finish = () => ok({ data: [], error: null }); }));
      // A plain date: parseISO reads it as local midnight, the same day in every time zone.
      const fresh = [{ id: 'r', record_date: '2026-12-13', accounts: [] }];
      let second!: Promise<void>;
      let secondDone = false;
      act(() => {
        void result.current.reload();
        second = result.current.reload().then(() => {
          secondDone = true;
        });
      });
      order.mockResolvedValueOnce({ data: fresh, error: null });
      await act(async () => {
        await Promise.resolve();
      });
      expect(secondDone).toBe(false);
      await act(async () => {
        finish();
        await second;
      });
      // Resolved after the second fetch, so the day it read is shown.
      expect(order).toHaveBeenCalledTimes(2);
      expect(result.current.data['2026-12-13']).toBeDefined();
    });

    it('resolves to whether its last pass read the records', async () => {
      const order = supabase.from('daily_records').select().eq('user_id', 'test-user').order as jest.Mock;
      order.mockResolvedValue({ data: [], error: null });
      const { result } = renderHook(() => useBankData());
      await waitFor(() => expect(result.current.loading).toBe(false));
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      order.mockRejectedValueOnce(new Error('offline'));
      let ok: boolean | undefined;
      await act(async () => {
        ok = await result.current.reload();
      });
      expect(ok).toBe(false);
      await act(async () => {
        ok = await result.current.reload();
      });
      expect(ok).toBe(true);
    });
  });
});
