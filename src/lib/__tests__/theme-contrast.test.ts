/**
 * Contrast of the design tokens the screens draw text with (src/app/globals.css),
 * light and dark, against WCAG AA for normal text (4.5:1). The dark pairs are
 * the ones the dark-mode audit fixed or relies on; the light pairs are the
 * ones that already pass, so they cannot regress.
 */
import * as fs from 'fs';
import * as path from 'path';
import { THEME_COLORS } from '../theme';

const css = fs.readFileSync(path.join(__dirname, '../../app/globals.css'), 'utf8');

function tokens(selector: ':root' | '.dark'): Record<string, [number, number, number]> {
  const block = css.match(new RegExp(`\\n\\s*${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1];
  if (!block) throw new Error(`no ${selector} block`);
  const out: Record<string, [number, number, number]> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%;/g)) {
    out[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4])];
  }
  return out;
}

function rgb([h, s, l]: [number, number, number]): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function luminance(c: [number, number, number]): number {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = c.map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [luminance(rgb(a)), luminance(rgb(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const hex = (c: [number, number, number]) => '#' + rgb(c).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

const DARK_PAIRS: [string, string][] = [
  ['foreground', 'background'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'muted'],
  ['secondary-foreground', 'secondary'],
  ['primary-foreground', 'primary'],
  ['primary', 'background'],
  // Success toasts, focused menu rows and the calendar's today.
  ['accent-foreground', 'accent'],
  // text-destructive (form errors, matured FDs, alerts) and destructive buttons and badges.
  ['destructive', 'background'],
  ['destructive-foreground', 'destructive'],
];

const LIGHT_PAIRS: [string, string][] = [
  ['foreground', 'background'],
  ['popover-foreground', 'popover'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
];

describe('theme tokens', () => {
  const dark = tokens('.dark');
  const light = tokens(':root');

  it.each(DARK_PAIRS)('dark: %s on %s reads at 4.5:1 or more', (fg, bg) => {
    expect(contrast(dark[fg], dark[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(LIGHT_PAIRS)('light: %s on %s reads at 4.5:1 or more', (fg, bg) => {
    expect(contrast(light[fg], light[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it('the browser bar colours are the background tokens', () => {
    expect(THEME_COLORS.light).toBe(hex(light.background));
    expect(THEME_COLORS.dark).toBe(hex(dark.background));
  });

  it('the Android window colours are the background tokens', () => {
    const res = path.join(__dirname, '../../../android/app/src/main/res');
    const color = (dir: string) => fs.readFileSync(path.join(res, dir, 'colors.xml'), 'utf8').match(/name="app_background">(#[0-9A-Fa-f]{6})</)?.[1]?.toLowerCase();
    expect(color('values')).toBe(hex(light.background));
    expect(color('values-night')).toBe(hex(dark.background));
  });
});
