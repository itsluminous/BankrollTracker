/** Dialog states the dev preview can show, selected with ?state=. Shared by the server page and the client. */
export const SCENES = [
  'idle',
  'progress',
  /** The run in progress with the Steps drawer open under the bar. */
  'steps',
  /** The app typing the login: the page is locked for that moment and the bar says so. */
  'login-locked',
  'captcha',
  'otp-manual',
  'otp-autofill',
  'login',
  'timeout',
  'security',
  'offer',
  'summary',
  'web',
  'blocked-offer',
  'blocked-summary',
  /** A run that fills logins asks for the locked vault through its unlock prompt. */
  'unlock',
  /** The passphrase typed in that prompt; the run then goes on. */
  'unlocked-progress',
  /** The vault locked during a run: later fills stop, and the dialog says so. */
  'vault-locked',
  /** The PNB login's page was sent to the bank's maintenance page: its row says the bank is down. */
  'maintenance',
  /**
   * The dashboard behind the dialog shows an older day (2 Dec 2026); the run finishes and saves.
   * Closing its summary shows the newest day with balances, the run's own day (5 Dec 2026).
   */
  'summary-close',
] as const;
export type Scene = (typeof SCENES)[number];
