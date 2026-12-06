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

/**
 * A control the engine may fill or click: isActionable, and not undrawn by its own or an
 * ancestor's style, as the phone host judges it (ScriptBuilder ACTIONABLE): display none,
 * visibility hidden or collapse, or opacity 0. On a parsed snapshot (no CSS, no window) only
 * inline styles can say so; on a live document computed style is read too. The host still
 * decides on the real layout. Only for targets: adapters keep isActionable for what a page
 * shows, so a prompt that is fading in (opacity 0 at its start) still counts as showing.
 */
export function isTargetActionable(el: Element): boolean {
  if (!isActionable(el)) return false;
  const view = el.ownerDocument?.defaultView ?? null;
  for (let n: Element | null = el; n; n = n.parentElement) {
    const style = (n.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
    if (style.includes('visibility:collapse') || /(^|;)opacity:(?=[\d.])0*\.?0*%?(;|$|!)/.test(style)) return false;
    if (view && typeof view.getComputedStyle === 'function') {
      const s = view.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || parseFloat(s.opacity) === 0) return false;
    }
  }
  return true;
}

/** Elements that draw a box of their own even when empty. */
const SELF_DRAWN = new Set(['img', 'input', 'button', 'select', 'textarea', 'svg', 'canvas', 'iframe', 'video', 'object', 'embed', 'progress', 'meter', 'hr']);

function inlineStyle(el: Element): string {
  return (el.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
}

/** Something inside `el` (or `el` itself) would draw: text, or an element that draws itself. */
function hiddenByMarkup(el: Element): boolean {
  if (el.hasAttribute('hidden') || inlineStyle(el).includes('display:none')) return true;
  if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return true;
  return el.tagName === 'INPUT' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden';
}

function drawsSomething(el: Element, inheritedHidden: boolean): boolean {
  if (hiddenByMarkup(el)) return false;
  const style = inlineStyle(el);
  const hidden = style.includes('visibility:visible') ? false : inheritedHidden || style.includes('visibility:hidden') || style.includes('visibility:collapse');
  if (!hidden) {
    if (SELF_DRAWN.has(el.tagName.toLowerCase())) return true;
    for (const n of Array.from(el.childNodes)) if (n.nodeType === 3 && (n.textContent ?? '').trim() !== '') return true;
  }
  return Array.from(el.children).some((ch) => drawsSomething(ch, hidden));
}

/**
 * An element whose whole content its own markup hides: no text of its own and at least one child
 * element, every one hidden by markup (hidden attribute, inline display:none, a closed <dialog>,
 * input type=hidden). HDFC's sign-in page keeps such a dialog wrapper. Narrower than !isRendered
 * on purpose, for the adapters' dialog checks: an empty dialog with no children (an overlay drawn
 * by CSS) still counts as a dialog there.
 */
export function isHiddenShell(el: Element): boolean {
  const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '');
  return !ownText && el.children.length > 0 && Array.from(el.children).every(hiddenByMarkup);
}

/**
 * Markup-only stand-in for the phone host's blocker rule (ScriptBuilder.SHOWS): a matched blocker
 * stops an action only while it is rendered. On a parsed snapshot there is no layout, so
 * "rendered" is approximated as: no ancestor hidden by its markup (hidden attribute, inline
 * display:none, a closed <dialog>), and the element or something inside it draws (text, or an element that draws a
 * box of its own) and is not inline visibility:hidden. An empty wrapper, or one whose content is
 * all hidden (HDFC's sign-in page keeps one), is not rendered. Used by the test host; the phone
 * host decides on the real layout.
 */
export function isRendered(el: Element): boolean {
  for (let n: Element | null = el.parentElement; n; n = n.parentElement) {
    if (hiddenByMarkup(n)) return false;
  }
  let inheritedHidden = false;
  for (let n: Element | null = el.parentElement; n; n = n.parentElement) {
    const s = inlineStyle(n);
    if (s.includes('visibility:visible')) break;
    if (s.includes('visibility:hidden') || s.includes('visibility:collapse')) {
      inheritedHidden = true;
      break;
    }
  }
  return drawsSomething(el, inheritedHidden);
}
