/** @jest-environment node */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PUBLIC_APP_HOST } from '../share-link';

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/**
 * The release signing certificate (SHA-256) of the published APKs, read from v0.1.0 and v0.1.14
 * with apksigner. The debug key (CN=Android Debug) is a different certificate and must not be
 * listed: a debug build is not meant to own the site's links.
 */
const RELEASE_CERT = '6C:35:77:CF:D2:A4:53:89:07:5A:96:36:7F:25:27:66:C1:45:3F:34:2B:62:C1:F4:C0:4C:ED:99:0E:F7:65:57';

describe('Android App Links', () => {
  it('assetlinks.json lets only the release-signed app handle the site', () => {
    const json = JSON.parse(read('public/.well-known/assetlinks.json'));
    expect(json).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.itsluminous.bankroll', sha256_cert_fingerprints: [RELEASE_CERT] },
      },
    ]);
  });

  it('the manifest claims the same host, verified, for https only', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    const filter = manifest.match(/<intent-filter android:autoVerify="true">([\s\S]*?)<\/intent-filter>/);
    expect(filter).not.toBeNull();
    const body = filter![1];
    expect(body).toContain('android.intent.action.VIEW');
    expect(body).toContain('android.intent.category.BROWSABLE');
    expect(body.match(/android:scheme="([^"]+)"/g)).toEqual(['android:scheme="https"']);
    expect(body.match(/android:host="([^"]+)"/g)).toEqual([`android:host="${PUBLIC_APP_HOST}"`]);
  });

  it('the app id and the native link check name the same package and host', () => {
    expect(read('capacitor.config.ts')).toContain("appId: 'com.itsluminous.bankroll'");
    expect(read('android/app/src/main/java/com/itsluminous/bankroll/applinks/AppLink.java')).toContain(`HOST = "${PUBLIC_APP_HOST}"`);
  });

  it('nothing redirects or rewrites /.well-known (no vercel.json, no Next redirects)', () => {
    expect(fs.existsSync(path.join(ROOT, 'vercel.json'))).toBe(false);
    const next = read('next.config.ts');
    expect(next).not.toMatch(/redirects|rewrites|trailingSlash|basePath/);
  });
});
