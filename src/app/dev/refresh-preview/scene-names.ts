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
] as const;
export type Scene = (typeof SCENES)[number];
