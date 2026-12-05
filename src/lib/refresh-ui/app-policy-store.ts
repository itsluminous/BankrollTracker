import type { SupabaseClient } from '@supabase/supabase-js';
import { DbPolicyStore } from './db-policy-store';
import { browserStorage, LocalPolicyStore, type PolicyStore } from './local-policy-store';

let shared: { client: SupabaseClient; store: DbPolicyStore } | null = null;

/**
 * The one per-login policy store of this app instance: the caps on the
 * bank_logins rows (DbPolicyStore), with this device's cache as a fallback.
 * The refresh engine (through productionRefreshDeps) and Settings (through
 * AppProviders) must use the same instance, so a cap the engine has written
 * but the database has not confirmed yet is seen by both.
 *
 * In the browser the cache uses window.localStorage. During `next build`
 * prerendering it is created with no storage; that copy is never written and
 * never reaches the browser.
 */
export function appPolicyStore(client: SupabaseClient): PolicyStore {
  if (!shared || shared.client !== client) {
    shared = { client, store: new DbPolicyStore(client, new LocalPolicyStore(browserStorage())) };
  }
  return shared.store;
}
