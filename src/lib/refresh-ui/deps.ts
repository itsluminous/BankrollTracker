import type { ComponentType } from 'react';
import { format } from 'date-fns';
import type {
  BankAdapter,
  Clock,
  EngineOptions,
  LoginTarget,
  RefreshHost,
  RefreshStore,
  ResultSink,
  SecretResolver,
} from '@/lib/refresh';

/**
 * Renders the visible bank page. The native host supplies it (the Android
 * WebView plugin draws the real bank page); the dev preview supplies a
 * sandboxed fixture. `interactive` false means watch-only: the user's touches
 * must not reach the page.
 */
export interface BankPageProps {
  interactive: boolean;
  origin: string | null;
}

/** SMS User Consent on Android: resolves with the OTP the user allowed, or null. */
export interface SmsAutofill {
  listen(signal: AbortSignal): Promise<string | null>;
}

/** What a device that can refresh provides. The web app has none. */
export interface RefreshPlatform {
  /** Short label stored with each run, for example "Android app". */
  device: string;
  adapters: readonly BankAdapter[];
  /** The host resolves credentials itself through the vault, right before typing. */
  createHost(secrets: SecretResolver): RefreshHost;
  BankPage: ComponentType<BankPageProps>;
  smsAutofill?: SmsAutofill;
}

/**
 * The vault, owned by the Settings worker. Resolves to null while it is locked;
 * the dialog then points to Settings and never asks for the passphrase itself.
 */
export type GetUnlockedVault = () => Promise<SecretResolver | null>;

export interface RefreshDeps {
  /** null on the web: the dialog shows "Refresh runs in the Android app". */
  platform: RefreshPlatform | null;
  store: RefreshStore;
  sink: ResultSink;
  /** Bank logins from Settings, in Settings order. Labels never carry a username. */
  loadLogins: () => Promise<LoginTarget[]>;
  getUnlockedVault: GetUnlockedVault;
  clock: Clock;
  newId?: () => string;
  engineOptions?: Partial<EngineOptions>;
}

/** The record date for a refresh: the device's local calendar day. */
export function recordDateOf(clock: Clock): string {
  return format(new Date(clock.now()), 'yyyy-MM-dd');
}
