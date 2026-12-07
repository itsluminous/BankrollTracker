import * as fs from 'fs';
import * as path from 'path';
import { PHASE_DEVELOPMENT_SERVER, PHASE_EXPORT, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants';
import { pageExtensionsFor } from '../page-extensions';

const SRC = path.join(__dirname, '..', '..', '..');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(p);
    return /\.(tsx?|jsx?)$/.test(e.name) ? [p] : [];
  });
}

describe('dev preview pages', () => {
  it('are pages only under next dev', () => {
    expect(pageExtensionsFor(PHASE_DEVELOPMENT_SERVER)).toEqual(['dev.tsx', 'tsx', 'ts', 'jsx', 'js']);
    for (const phase of [PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER, PHASE_EXPORT, 'unknown']) {
      const ext = pageExtensionsFor(phase);
      expect(ext).not.toContain('dev.tsx');
      // page.dev.tsx minus a production extension is "page.dev", not "page".
      expect(ext.some((x) => 'page.dev.tsx' === `page.${x}`)).toBe(false);
    }
  });

  it('are imported by nothing outside the preview folder', () => {
    const preview = path.join(SRC, 'app', 'dev');
    const offenders = files(SRC)
      .filter((f) => !f.startsWith(preview + path.sep) && !f.includes(`${path.sep}__tests__${path.sep}`))
      .filter((f) => /from ['"](@\/app\/dev|\.{1,2}\/.*dev\/(refresh|settings|header)-preview)/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('every page file in the preview folder is a page.dev file', () => {
    const preview = path.join(SRC, 'app', 'dev');
    const pages = files(preview).filter((f) => /[\\/](page|layout|route|template|default|loading|error|not-found)\.[jt]sx?$/.test(f));
    expect(pages).toEqual([]);
  });
});
