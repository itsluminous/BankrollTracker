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
