import { browserStorage, LocalPolicyStore, type PolicyStore } from './local-policy-store';

let shared: LocalPolicyStore | null = null;

/**
 * The one per-login policy store of this app instance. The refresh engine
 * (through productionRefreshDeps) and Settings (through AppProviders) must
 * read and write the same instance: LocalPolicyStore keeps a copy of each
 * policy it wrote in memory, so a second instance would not see a raise or a
 * cap made through the first until the page reloads.
 *
 * Created on first use in the browser, where window.localStorage exists.
 */
export function appPolicyStore(): PolicyStore {
  if (!shared) shared = new LocalPolicyStore(browserStorage());
  return shared;
}
