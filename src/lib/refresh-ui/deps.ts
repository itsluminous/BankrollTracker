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
import type { LogEnv } from '@/lib/diagnostics/record';
import type { NativeDiagEvent } from '@/lib/diagnostics/recorder';
import type { RefreshLogStore } from '@/lib/diagnostics/store';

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
  /**
   * Opens the soft keyboard on the app's own focused field: the in-app OTP or CAPTCHA box, right
   * after it took the focus. A WebView opens no keyboard for a focus no tap made, and the bank
   * page, drawn over the app, may hold the input focus. Never called for a prompt the bank page
   * shows itself. Never throws. takeFocus false (the app is back in view, or the lock lifted, with
   * the box still focused): the keyboard opens only if the app page still has the input focus, so
   * a bank field the person had moved to keeps it.
   */
  showKeyboard?(opts?: { takeFocus?: boolean }): void;
  /**
   * Ends the last run's bank login session (closes its windows, clears its
   * cookies and web storage). Called once the dialog of a finished run is
   * closed, and when the Refresh button unmounts.
   */
  endSession?(): Promise<void>;
  /**
   * Keeps the screen from timing out until the returned release is called
   * (idempotent). The controller holds it for as long as a run is in
   * progress. Never throws.
   */
  holdScreenOn?(): () => void;
  /**
   * The refresh log's native side (src/lib/diagnostics): device facts and the bank page's native
   * events. Absent where there is none; the log then has fewer lines.
   */
  diagnostics?: PlatformDiagnostics;
}

/** Device facts and native bank-page events for the refresh log. Neither may throw into a run. */
export interface PlatformDiagnostics {
  env(): Promise<Partial<LogEnv>>;
  /** Starts listening; returns the stop function. */
  listen(onEvent: (e: NativeDiagEvent) => void): () => void;
}

/**
 * Credentials for one run: the resolver the host calls at each fill.
 * `isLocked` (when present) turns true once the vault locks; no fill of the
 * run can happen after that, and the dialog says so.
 */
export interface RunSecrets extends SecretResolver {
  isLocked?(): boolean;
}

/**
 * Called when a run starts that has a login the app fills. Production asks
 * through the vault's own unlock prompt (vaultUnlocker). Resolves to null when
 * the vault stays locked (the prompt was closed): the run does not start.
 */
export type GetUnlockedVault = () => Promise<RunSecrets | null>;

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
  /**
   * Where the refresh log of a run that did not finish is kept (src/lib/diagnostics/store.ts).
   * Omitted: the app's localStorage. null: no log.
   */
  refreshLogs?: RefreshLogStore | null;
}

/** The record date for a refresh: the device's local calendar day. */
export function recordDateOf(clock: Clock): string {
  return format(new Date(clock.now()), 'yyyy-MM-dd');
}
