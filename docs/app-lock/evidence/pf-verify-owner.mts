// Lines 62-111 copied verbatim from PersonalFinance components/balance-visibility.tsx (commit 4b151ff)
export async function verifyDeviceOwner(): Promise<boolean> {
  if (typeof window === 'undefined') return true;

  const isTouchDevice = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  if (!isTouchDevice) return true;

  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials?.create) {
    return true;
  }

  try {
    const available =
      await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    if (!available) return true;

    // Creating a throwaway, non-resident platform credential forces the OS
    // screen-lock prompt (Face ID / fingerprint, with PIN/pattern fallback).
    // The credential is never stored or used for anything else.
    await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Finance Tracker' },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'balance-visibility-check',
          displayName: 'Balance visibility check',
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 }, // ES256
          { type: 'public-key', alg: -257 }, // RS256
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'discouraged',
        },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    return true;
  } catch (error) {
    // NotAllowedError = the user cancelled or failed the screen-lock check.
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      return false;
    }
    // Anything else (unsupported API, quirks) — don't lock the user out.
    return true;
  }
}
