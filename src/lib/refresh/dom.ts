/**
 * A field or button the engine may act on: present, enabled and not hidden.
 * Checked on the parsed snapshot, so only markup counts (inline styles and
 * attributes). The host contract requires the host to also refuse a target
 * that computed style hides (a CSS class), since only it can see layout.
 */
export function isActionable(el: Element): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.hasAttribute('hidden') || n.hasAttribute('inert') || n.getAttribute('aria-hidden') === 'true') return false;
    const style = (n.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
    if (style.includes('display:none') || style.includes('visibility:hidden')) return false;
    if (n !== el && n.tagName === 'FIELDSET' && n.hasAttribute('disabled')) return false;
  }
  return true;
}
