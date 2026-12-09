/**
 * The browser's app lock: a platform authenticator (Touch ID, Windows Hello, a phone's screen
 * lock) asked through WebAuthn with user verification required. Each unlock creates a throwaway,
 * non-discoverable credential that is never stored or sent anywhere. Only a resolved credential
 * whose authenticator data says the user was verified unlocks; every error, a cancel included,
 * keeps the lock. This is a privacy screen, not security: anyone with the browser's devtools can
 * remove it. FLAG_SECURE does not exist in a browser.
 */
import type { AppLockAuthenticator, AuthFailure, AuthResult, Availability } from './authenticator';

/** The UV ("user verified") bit of the authenticator data flags byte (WebAuthn, section 6.1). */
const UV = 0x04;
const FLAGS_OFFSET = 32;

export interface WebAuthnEnv {
  isSecureContext: boolean;
  PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> };
  credentials?: { create(o: CredentialCreationOptions): Promise<Credential | null> };
  getRandomValues(a: Uint8Array): Uint8Array;
}

function browserEnv(): WebAuthnEnv | null {
  if (typeof window === 'undefined') return null;
  return {
    isSecureContext: window.isSecureContext,
    PublicKeyCredential: (window as unknown as { PublicKeyCredential?: WebAuthnEnv['PublicKeyCredential'] }).PublicKeyCredential,
    credentials: typeof navigator !== 'undefined' ? navigator.credentials : undefined,
    getRandomValues: (a) => window.crypto.getRandomValues(a),
  };
}

function userVerified(cred: Credential | null): boolean {
  if (!cred || cred.type !== 'public-key') return false;
  const response = (cred as PublicKeyCredential).response as AuthenticatorAttestationResponse | undefined;
  if (!response || typeof response.getAuthenticatorData !== 'function') return false;
  try {
    const data = new Uint8Array(response.getAuthenticatorData());
    return data.length > FLAGS_OFFSET && (data[FLAGS_OFFSET] & UV) === UV;
  } catch {
    return false;
  }
}

/** NotAllowedError is a cancel or a timeout; anything else is an error. Neither unlocks. */
function failureOfDom(e: unknown): AuthFailure {
  return e && typeof e === 'object' && (e as { name?: unknown }).name === 'NotAllowedError' ? 'CANCELLED' : 'ERROR';
}

export function webAuthenticator(envOf: () => WebAuthnEnv | null = browserEnv): AppLockAuthenticator {
  return {
    async isAvailable(): Promise<Availability> {
      const env = envOf();
      const check = env?.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable;
      if (!env || !env.isSecureContext || typeof check !== 'function' || !env.credentials) {
        return { available: false, reason: 'UNSUPPORTED' };
      }
      try {
        return (await check.call(env.PublicKeyCredential)) === true ? { available: true } : { available: false, reason: 'UNSUPPORTED' };
      } catch {
        return { available: false, reason: 'UNSUPPORTED' };
      }
    },
    async authenticate(text): Promise<AuthResult> {
      const env = envOf();
      if (!env || !env.isSecureContext || !env.credentials) return { ok: false, reason: 'ERROR' };
      try {
        const cred = await env.credentials.create({
          publicKey: {
            challenge: env.getRandomValues(new Uint8Array(32)),
            rp: { name: text.title },
            user: { id: env.getRandomValues(new Uint8Array(16)), name: 'app-lock', displayName: text.subtitle },
            pubKeyCredParams: [
              { type: 'public-key', alg: -7 },
              { type: 'public-key', alg: -257 },
            ],
            authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
            attestation: 'none',
            timeout: 60_000,
          },
        });
        return userVerified(cred) ? { ok: true } : { ok: false, reason: 'ERROR' };
      } catch (e) {
        return { ok: false, reason: failureOfDom(e) };
      }
    },
    async setSecureWindow() {
      return true;
    },
  };
}
