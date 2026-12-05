import '@testing-library/jest-dom';

// Node-environment test files (the vault crypto tests need WebCrypto, which
// jsdom lacks) load this setup too, and they have no window.
if (typeof window !== 'undefined') {
  // jsdom has no crypto.subtle or TextEncoder. Screen and hook tests run the
  // real vault code, so give them Node's WebCrypto (same API as browsers).
  const { webcrypto } = require('node:crypto');
  const { TextEncoder, TextDecoder } = require('node:util');
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true });
  }
  if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
    globalThis.TextDecoder = TextDecoder;
  }

  // Radix primitives (checkbox, switch) measure themselves; jsdom has no ResizeObserver.
  if (typeof window.ResizeObserver === 'undefined') {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: jest.fn().mockImplementation(query => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(), // deprecated
      removeListener: jest.fn(), // deprecated
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
}
