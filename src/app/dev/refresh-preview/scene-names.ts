/** Dialog states the dev preview can show, selected with ?state=. Shared by the server page and the client. */
export const SCENES = [
  'idle',
  'progress',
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
] as const;
export type Scene = (typeof SCENES)[number];
