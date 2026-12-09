import { APP_LOCK_STORAGE_KEY, DEFAULT_SETTINGS, lockActive, readSettings, writeSettings } from '../settings';

function memory(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    raw: m,
  };
}

describe('app lock settings', () => {
  it('is off, 5 minutes, desktop off when nothing is stored', () => {
    expect(readSettings(memory())).toEqual({ enabled: false, timeoutMs: 300_000, desktop: false });
    expect(readSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips what it wrote', () => {
    const s = memory();
    expect(writeSettings(s, { enabled: true, timeoutMs: 60_000, desktop: false })).toBe(true);
    expect(JSON.parse(s.raw.get(APP_LOCK_STORAGE_KEY)!)).toEqual({ enabled: true, timeoutMs: 60_000, desktop: false });
    expect(readSettings(s)).toEqual({ enabled: true, timeoutMs: 60_000, desktop: false });
  });

  it.each(['{', 'null', '"on"', '[]', '{"enabled":"yes","desktop":false}', '{"timeoutMs":0}'])(
    'treats an unreadable stored value (%s) as on (fails closed)',
    (raw) => {
      expect(readSettings(memory({ [APP_LOCK_STORAGE_KEY]: raw }))).toEqual({ enabled: true, timeoutMs: 300_000, desktop: true });
    },
  );

  it('treats storage that throws as on (fails closed)', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readSettings(throwing).enabled).toBe(true);
    expect(readSettings(throwing).desktop).toBe(true);
  });

  it('keeps only the four timeout choices', () => {
    const s = memory({ [APP_LOCK_STORAGE_KEY]: '{"enabled":true,"desktop":false,"timeoutMs":12345}' });
    expect(readSettings(s).timeoutMs).toBe(300_000);
    for (const ms of [0, 60_000, 300_000, 900_000]) {
      writeSettings(s, { enabled: true, desktop: false, timeoutMs: ms });
      expect(readSettings(s).timeoutMs).toBe(ms);
    }
  });

  it('reports a failed write', () => {
    expect(writeSettings(null, DEFAULT_SETTINGS)).toBe(false);
    expect(
      writeSettings(
        {
          setItem: () => {
            throw new Error('quota');
          },
        },
        DEFAULT_SETTINGS,
      ),
    ).toBe(false);
  });

  it('applies the Android switch in the app and the desktop switch in a browser', () => {
    expect(lockActive({ enabled: true, desktop: false, timeoutMs: 0 }, true)).toBe(true);
    expect(lockActive({ enabled: true, desktop: false, timeoutMs: 0 }, false)).toBe(false);
    expect(lockActive({ enabled: false, desktop: true, timeoutMs: 0 }, false)).toBe(true);
    expect(lockActive({ enabled: false, desktop: true, timeoutMs: 0 }, true)).toBe(false);
  });
});
