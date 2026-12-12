/**
 * The path rule of the refresh log (share-failed-run-logs DESIGN.md section 2): a bank page's
 * address reduced to what can be shared. https only; the host is named only when it is one of the
 * adapter's origins, and a page on any other site is "(other site)" with no path at all; the query,
 * fragment and ;params are dropped; at most 7 segments; and a segment is kept only when it is one
 * of PATH_WORDS, the fixed words of the banks' own pages, else it becomes *. A name, username,
 * customer id or token in a path is never a listed word, so it never survives, whatever its shape.
 */

/**
 * The path words of the HDFC and PNB pages the adapters know (hdfc.ts, pnb.ts and the page
 * addresses of their recorded fixtures, __fixtures__/{hdfc,pnb}/real.json). A test keeps this list
 * equal to the words those files name.
 */
export const PATH_WORDS: readonly string[] = [
  // HDFC (now.hdfc.bank.in)
  'retail-app',
  'select-context',
  'dashboard',
  'accounts',
  'my-accounts',
  'list',
  'deposits',
  'fixed',
  'fixed-deposits',
  'error',
  'logout',
  'logoutuser',
  'auth',
  'realms',
  'retail',
  'protocol',
  'openid-connect',
  'login-actions',
  'required-action',
  'authenticate',
  // PNB (iretail.pnb.bank.in, ibanking.pnb.bank.in)
  'corp',
  'Finacle',
  'AuthenticationController',
];

export const OTHER_SITE = '(other site)';
export const MAX_PATH_SEGMENTS = 7;

/** A segment as the log keeps it: a listed word, else *. */
export function pathWord(s: string): string {
  if (s === '') return '';
  return PATH_WORDS.includes(s) ? s : '*';
}

/** Origin and path of `url` under the path rule, for example "now.hdfc.bank.in /retail-app/". */
export function pagePath(url: string, allowedOrigins: readonly string[]): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return '(not a URL)';
  }
  if (u.protocol !== 'https:') return u.href === 'about:blank' ? 'about:blank' : '(other scheme)';
  if (!allowedOrigins.includes(u.origin)) return OTHER_SITE;
  // URL keeps ;params in the pathname; everything from the first ; goes.
  const segs = u.pathname.split(';')[0].split('/').slice(1, 1 + MAX_PATH_SEGMENTS);
  return `${u.host} /${segs.map(pathWord).join('/')}`;
}
