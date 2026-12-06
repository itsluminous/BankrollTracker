/**
 * isRendered: the markup-only stand-in, used by the test host, for the phone host's rule that a
 * blocker stops an action only while it is rendered (ScriptBuilder.SHOWS judges the real layout).
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import { pnbAdapter } from '../adapters/pnb';
import { isHiddenShell, isRendered } from '../dom';

const doc = (body: string) => new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html');
const el = (body: string, sel = '#t') => doc(body).querySelector(sel) as Element;

describe('isRendered', () => {
  it('an empty wrapper, or one whose content is all hidden, is not rendered', () => {
    expect(isRendered(el('<div id="t" aria-modal="true"></div>'))).toBe(false);
    expect(isRendered(el('<div id="t" aria-modal="true">\n   </div>'))).toBe(false);
    expect(isRendered(el('<div id="t"><div hidden>Another Login Detected</div><div style="display: none">x</div></div>'))).toBe(false);
  });

  it('hidden by its own or an ancestor\'s markup is not rendered', () => {
    expect(isRendered(el('<div id="t" hidden>Reset your password</div>'))).toBe(false);
    expect(isRendered(el('<div style="display:none"><div id="t">Reset</div></div>'))).toBe(false);
    expect(isRendered(el('<div id="t" style="visibility: hidden">Reset</div>'))).toBe(false);
    expect(isRendered(el('<div style="visibility:hidden"><p id="t">Reset</p></div>'))).toBe(false);
    expect(isRendered(el('<dialog><div id="t">Reset your password</div></dialog>'))).toBe(false);
    expect(isRendered(el('<form id="t"><input type="hidden" name="csrf"></form>'))).toBe(false);
    expect(isRendered(el('<dialog open><div id="t">Reset your password</div></dialog>'))).toBe(true);
  });

  it('anything that draws counts: text, a button, an image, an input, a visible child of a hidden parent', () => {
    expect(isRendered(el('<div id="t" role="dialog">Please reset your password!</div>'))).toBe(true);
    expect(isRendered(el('<div id="t"><span><button></button></span></div>'))).toBe(true);
    expect(isRendered(el('<div id="t"><img src="x.png"></div>'))).toBe(true);
    expect(isRendered(el('<form id="t"><input name="new-password"></form>'))).toBe(true);
    expect(isRendered(el('<div id="t" style="visibility:hidden"><p style="visibility:visible">Reset</p></div>'))).toBe(true);
    // Markup that only says "inert" or "aria-hidden" still draws on screen: it counts (errs toward stopping).
    expect(isRendered(el('<div id="t" inert aria-hidden="true">Reset</div>'))).toBe(true);
  });
});

describe('the adapters\' blockers on the real pre-login pages', () => {
  const real = (bank: string, file: string) =>
    new DOMParser().parseFromString(fs.readFileSync(path.join(__dirname, '..', '__fixtures__', bank, file), 'utf8'), 'text/html');

  it('HDFC: the session-alert wrapper matches a blocker selector, but nothing a blocker matches is rendered', () => {
    const d = real('hdfc', 'real/login.html');
    const matched = hdfcAdapter.blockers.flatMap((b) => Array.from(d.querySelectorAll(b)));
    expect(matched.map((m) => m.id)).toContain('multi-tab-active-session-alert-modal');
    expect(matched.filter(isRendered)).toEqual([]);
  });

  it('HDFC: once the wrapper shows its "Another Login Detected" content, it blocks', () => {
    const d = real('hdfc', 'real/login.html');
    d.querySelectorAll('#multi-tab-active-session-alert-modal > [hidden]').forEach((n) => n.removeAttribute('hidden'));
    const matched = hdfcAdapter.blockers.flatMap((b) => Array.from(d.querySelectorAll(b)));
    expect(matched.filter(isRendered).map((m) => m.id)).toContain('multi-tab-active-session-alert-modal');
  });

  it('isHiddenShell (the adapters\' dialog check) excludes only a wrapper whose children are all hidden', () => {
    const d = real('hdfc', 'real/login.html');
    expect(isHiddenShell(d.querySelector('#multi-tab-active-session-alert-modal') as Element)).toBe(true);
    expect(isHiddenShell(el('<div id="t" role="dialog"></div>'))).toBe(false);
    expect(isHiddenShell(el('<div id="t" role="dialog"><i class="icon-warning"></i></div>'))).toBe(false);
    expect(isHiddenShell(el('<div id="t" role="dialog">Reset<div hidden></div></div>'))).toBe(false);
    expect(isHiddenShell(el('<div id="t" role="dialog"><div hidden>a</div><p style="display:none">b</p></div>'))).toBe(true);
  });

  it('PNB: no blocker selector matches anything on its real landing or User ID page', () => {
    for (const file of ['real/landing.html', 'real/login-userid.html']) {
      const d = real('pnb', file);
      expect(pnbAdapter.blockers.flatMap((b) => Array.from(d.querySelectorAll(b)))).toEqual([]);
    }
  });
});
