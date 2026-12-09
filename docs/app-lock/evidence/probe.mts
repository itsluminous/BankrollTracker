// Runs PersonalFinance's verifyDeviceOwner under simulated environments.
import { verifyDeviceOwner } from './pf-verify-owner.mts';

type Env = { coarse: boolean; secure: boolean; pkc: 'absent' | { uvpaa: boolean }; create?: () => Promise<unknown> };
const g = globalThis as any;
function setEnv(e: Env) {
  g.window = { matchMedia: () => ({ matches: e.coarse }), isSecureContext: e.secure } as any;
  if (e.pkc !== 'absent') {
    const uv = e.pkc.uvpaa;
    g.window.PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => uv };
  }
  Object.defineProperty(globalThis, 'navigator', { value: { credentials: { create: e.create ?? (async () => ({})) } }, configurable: true });
}
const cases: [string, Env][] = [
  ['desktop browser (pointer: fine)', { coarse: false, secure: true, pkc: { uvpaa: true } }],
  ['phone, plain-HTTP (not secure context)', { coarse: true, secure: false, pkc: { uvpaa: true } }],
  ['phone WebView, no PublicKeyCredential', { coarse: true, secure: true, pkc: 'absent' }],
  ['phone WebView, no platform authenticator (UVPAA false)', { coarse: true, secure: true, pkc: { uvpaa: false } }],
  ['phone, create() rejects SecurityError (rpId not allowed)', { coarse: true, secure: true, pkc: { uvpaa: true }, create: async () => { throw new DOMException('x', 'SecurityError'); } }],
  ['phone, user cancels prompt (NotAllowedError)', { coarse: true, secure: true, pkc: { uvpaa: true }, create: async () => { throw new DOMException('x', 'NotAllowedError'); } }],
  ['phone, user passes prompt', { coarse: true, secure: true, pkc: { uvpaa: true } }],
];
for (const [name, env] of cases) {
  setEnv(env);
  const revealed = await verifyDeviceOwner();
  console.log(`${revealed ? 'REVEALS' : 'STAYS HIDDEN'}  | ${name}`);
}
