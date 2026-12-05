/** @jest-environment node */
import { PHASE_DEVELOPMENT_SERVER, PHASE_EXPORT, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants';
import nextConfig, { pageExtensionsFor } from '../../../../next.config';

describe('dev-only preview routes', () => {
  it('routes *.dev.tsx only under next dev', () => {
    expect(pageExtensionsFor(PHASE_DEVELOPMENT_SERVER)).toContain('dev.tsx');
    for (const phase of [PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER, PHASE_EXPORT, 'unknown']) {
      expect(pageExtensionsFor(phase).some((e) => e.startsWith('dev'))).toBe(false);
      expect(nextConfig(phase).pageExtensions).toEqual(['tsx', 'ts', 'jsx', 'js']);
    }
  });
});

describe('static export and the dev preview routes', () => {
  // refresh-ui's preview page is force-dynamic (it reads fixtures and the query
  // on the server); next dev refuses such a page while output is 'export'.
  it('exports in every build phase but not under next dev', () => {
    expect(nextConfig(PHASE_DEVELOPMENT_SERVER).output).toBeUndefined();
    for (const phase of [PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER, PHASE_EXPORT, 'unknown']) {
      expect(nextConfig(phase).output).toBe('export');
    }
  });
});
