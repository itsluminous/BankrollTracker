import * as fs from 'fs';
import * as path from 'path';
import { pageExtensions } from '../page-extensions';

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
    expect(pageExtensions('development')).toEqual(['dev.tsx', 'tsx', 'ts', 'jsx', 'js']);
    for (const env of ['production', 'test', undefined]) {
      const ext = pageExtensions(env);
      expect(ext).not.toContain('dev.tsx');
      // page.dev.tsx minus a production extension is "page.dev", not "page".
      expect(ext.some((x) => 'page.dev.tsx' === `page.${x}`)).toBe(false);
    }
  });

  it('are imported by nothing outside the preview folder', () => {
    const preview = path.join(SRC, 'app', 'dev');
    const offenders = files(SRC)
      .filter((f) => !f.startsWith(preview + path.sep) && !f.includes(`${path.sep}__tests__${path.sep}`))
      .filter((f) => /from ['"](@\/app\/dev|\.{1,2}\/.*dev\/refresh-preview)/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('every page file in the preview folder is a page.dev file', () => {
    const preview = path.join(SRC, 'app', 'dev');
    const pages = files(preview).filter((f) => /[\\/](page|layout|route|template|default|loading|error|not-found)\.[jt]sx?$/.test(f));
    expect(pages).toEqual([]);
  });
});
