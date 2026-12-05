/** @jest-environment node */

describe('vault test environment', () => {
  it('provides WebCrypto', () => {
    expect(globalThis.crypto).toBeDefined();
    expect(globalThis.crypto.subtle).toBeDefined();
    expect(typeof globalThis.crypto.getRandomValues).toBe('function');
  });
});
