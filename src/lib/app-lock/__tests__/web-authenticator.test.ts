import { webAuthenticator, type WebAuthnEnv } from '../web-authenticator';

const TEXT = { title: 'Unlock Balance Tracker', subtitle: 'Confirm it is you' };

function authData(flags: number): ArrayBuffer {
  const a = new Uint8Array(37);
  a[32] = flags;
  return a.buffer;
}

function credential(flags: number | null) {
  return {
    type: 'public-key',
    response: flags === null ? {} : { getAuthenticatorData: () => authData(flags) },
  } as unknown as Credential;
}

function env(over: Partial<WebAuthnEnv> = {}, create?: jest.Mock): WebAuthnEnv {
  return {
    isSecureContext: true,
    PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true },
    credentials: { create: create ?? jest.fn(async () => credential(0x05)) },
    getRandomValues: (a) => a.fill(7),
    ...over,
  };
}

describe('web authenticator', () => {
  it('is available only in a secure context with a user-verifying platform authenticator', async () => {
    await expect(webAuthenticator(() => env()).isAvailable()).resolves.toEqual({ available: true });
    await expect(webAuthenticator(() => env({ isSecureContext: false })).isAvailable()).resolves.toEqual({
      available: false,
      reason: 'UNSUPPORTED',
    });
    await expect(webAuthenticator(() => env({ PublicKeyCredential: undefined })).isAvailable()).resolves.toMatchObject({ available: false });
    await expect(
      webAuthenticator(() => env({ PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => false } })).isAvailable(),
    ).resolves.toMatchObject({ available: false });
    await expect(
      webAuthenticator(() =>
        env({
          PublicKeyCredential: {
            isUserVerifyingPlatformAuthenticatorAvailable: async () => {
              throw new Error('x');
            },
          },
        }),
      ).isAvailable(),
    ).resolves.toMatchObject({ available: false });
    await expect(webAuthenticator(() => null).isAvailable()).resolves.toMatchObject({ available: false });
  });

  it('unlocks on a platform credential with the user-verified flag, asking for user verification', async () => {
    const create = jest.fn(async () => credential(0x05));
    await expect(webAuthenticator(() => env({}, create)).authenticate(TEXT)).resolves.toEqual({ ok: true });
    const opts = (create.mock.calls[0] as unknown as [CredentialCreationOptions])[0].publicKey!;
    expect(opts.authenticatorSelection).toMatchObject({ authenticatorAttachment: 'platform', userVerification: 'required' });
  });

  it.each([
    ['no credential', null],
    ['a credential without the user-verified flag', credential(0x01)],
    ['a credential without authenticator data', credential(null)],
    ['a credential of another type', { type: 'password' } as unknown as Credential],
  ])('keeps the lock for %s', async (_name, cred) => {
    const create = jest.fn(async () => cred);
    await expect(webAuthenticator(() => env({}, create as jest.Mock)).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
  });

  it('keeps the lock on a cancel or timeout (NotAllowedError) and on every other error', async () => {
    const cancel = jest.fn(async () => {
      throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
    });
    await expect(webAuthenticator(() => env({}, cancel)).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'CANCELLED' });
    for (const name of ['InvalidStateError', 'SecurityError', 'NotSupportedError', 'AbortError', 'TypeError']) {
      const fail = jest.fn(async () => {
        throw Object.assign(new Error('no'), { name });
      });
      await expect(webAuthenticator(() => env({}, fail)).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
    }
    await expect(webAuthenticator(() => env({ isSecureContext: false })).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
    await expect(webAuthenticator(() => null).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
  });

  it('has no window flag to set', async () => {
    await expect(webAuthenticator(() => env()).setSecureWindow(true)).resolves.toBe(true);
  });
});
