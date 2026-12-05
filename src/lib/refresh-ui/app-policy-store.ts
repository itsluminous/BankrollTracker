import { browserStorage, LocalPolicyStore, type PolicyStore } from './local-policy-store';

let shared: LocalPolicyStore | null = null;

/**
 * The one per-login policy store of this app instance. The refresh engine
 * (through productionRefreshDeps) and Settings (through AppProviders) must
 * read and write the same instance: LocalPolicyStore answers from its own
 * in-memory copy of each policy it wrote, so an instance that once wrote a
 * login would keep that copy and miss a later raise or cap made through
 * another instance until the page reloads.
 *
 * In the browser it is created on first use with window.localStorage. During
 * `next build` prerendering it is created in the build process with no
 * storage; that copy is never written and never reaches the browser.
 */
export function appPolicyStore(): PolicyStore {
  if (!shared) shared = new LocalPolicyStore(browserStorage());
  return shared;
}
