/** @jest-environment node */
import * as fs from 'node:fs';
import * as path from 'node:path';
import en from '../../../locales/en/translation.json';
import type { SettingsErrorCode } from '@/lib/settings/errors';

const ROOT = path.join(__dirname, '..', '..', '..');

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : filesUnder(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

/** A key, or the plural forms i18next picks from it (key_one, key_other) when it is called with a count. */
function has(key: string): boolean {
  return hasExact(key) || hasExact(`${key}_other`);
}

function hasExact(key: string): boolean {
  let node: unknown = en;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string';
}

describe('settings, vault and refresh log translations', () => {
  const sources = [
    ...filesUnder(path.join(ROOT, 'components', 'settings')),
    ...filesUnder(path.join(ROOT, 'components', 'vault')),
    path.join(ROOT, 'app', 'bankroll-tracker-client.tsx'),
    path.join(ROOT, 'components', 'header-menu.tsx'),
  ];

  it('has an English string for every literal key the screens use', () => {
    const keys = new Set<string>();
    for (const f of sources) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\bt\(\s*['`]((?:settings|vault|refreshLogs|appLock)\.[A-Za-z0-9_.]+)['`]/g)) keys.add(m[1]);
    }
    expect(keys.size).toBeGreaterThan(50);
    expect([...keys].filter((k) => !has(k))).toEqual([]);
  });

  it('has a message for every error code and both account kinds', () => {
    const codes: SettingsErrorCode[] = [
      'cancelled', 'signed_out', 'locked', 'wrong_passphrase', 'weak_passphrase', 'passphrase_mismatch',
      'same_as_login', 'login_password_required', 'vault_conflict', 'vault_missing', 'device_failed',
      'load_failed', 'save_failed', 'delete_failed', 'reset_failed', 'decrypt_failed', 'crypto_failed',
      'partial_save', 'edit_partial',
    ];
    expect(codes.filter((c) => !has(`settings.errors.${c}`))).toEqual([]);
    expect(has('settings.kind.savings') && has('settings.kind.current')).toBe(true);
  });

  it('keeps the interpolation placeholders the screens pass', () => {
    expect(en.settings.usernameMasked).toContain('{{masked}}');
    expect(en.settings.passwordTitle).toContain('{{login}}');
    expect(en.vault.passphraseHint).toContain('{{min}}');
    expect(en.vault.resetTypeLabel).toContain('{{word}}');
  });

  it('has a label and a body for every login mode, and the cap dates', () => {
    const modes = ['user_types', 'autofill', 'auto'];
    const missing = modes.flatMap((m) => [`settings.loginMode.${m}`, `settings.loginMode.${m}Body`]).filter((k) => !has(k));
    expect(missing).toEqual([]);
    expect(en.settings.loginMode.lowered).toContain('{{date}}');
    expect(en.settings.loginMode.coolOff).toContain('{{date}}');
    expect(en.settings.loginMode.paused).toContain('{{date}}');
    expect(en.settings.loginMode.pausedNoDate).toBeTruthy();
    expect(en.settings.loginMode.policyUnknown).toBeTruthy();
    for (const k of ['savedChoice', 'keepCapped', 'unsupported'] as const) expect(en.settings.loginMode[k]).toContain('{{mode}}');
    expect(en.settings.loginMode.unsupported).toContain('{{bank}}');
  });
});
