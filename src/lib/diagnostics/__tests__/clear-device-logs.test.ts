import { clearDeviceLogs, LOG_KEY_PREFIX, LOG_OWNER_KEY } from '../store';

describe('clearDeviceLogs', () => {
  it("removes this app's refresh logs and owner mark from localStorage, and nothing else", () => {
    window.localStorage.clear();
    window.localStorage.setItem(`${LOG_KEY_PREFIX}00000000-0000-4000-8000-000000000001`, '{}');
    window.localStorage.setItem(LOG_OWNER_KEY, 'user-a');
    window.localStorage.setItem('bankroll.other', 'kept');
    clearDeviceLogs();
    expect(Object.keys(window.localStorage)).toEqual(['bankroll.other']);
  });
});
