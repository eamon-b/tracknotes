/**
 * App links: the site's `.well-known` files must vouch for exactly the app and
 * the URL that `mobile/app.json` claims, or the OS quietly opens the browser
 * instead (mobile/src/navigation/app-links.ts has the whole picture).
 *
 * Nothing at build time checks these files, and a mismatch only shows on a
 * phone, so the agreement is pinned here: the app id, the host, the shared-plan
 * path, and that no placeholder signing value is left in the files.
 */

import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const appJson = JSON.parse(read('mobile/app.json')) as {
  expo: {
    ios: { bundleIdentifier: string; associatedDomains?: string[] };
    android: {
      package: string;
      intentFilters: { autoVerify?: boolean; data: { scheme?: string; host?: string; path?: string }[] }[];
    };
  };
};
const aasa = JSON.parse(read('public/.well-known/apple-app-site-association')) as {
  applinks: { details: { appIDs: string[]; components: { '/': string; '?'?: Record<string, string> }[] }[] };
};
const assetlinks = JSON.parse(read('public/.well-known/assetlinks.json')) as {
  relation: string[];
  target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
}[];

const HOST = 'tracknotes.info';
const PATH = '/shared-plan.html';

describe('app links', () => {
  it('the API mints shared-plan links on the claimed host and path', () => {
    expect(read('workers/comments-api/wrangler.toml')).toMatch(/^SITE_BASE = "https:\/\/tracknotes\.info"$/m);
    expect(read('workers/comments-api/src/plans.ts')).toContain('/shared-plan.html?s=');
  });

  it('iOS: the app claims the domain and the site names the app and the path', () => {
    const { ios } = appJson.expo;
    expect(ios.associatedDomains).toEqual([`applinks:${HOST}`]);
    const [detail] = aasa.applinks.details;
    expect(detail.appIDs).toHaveLength(1);
    expect(detail.appIDs[0]).toMatch(new RegExp(`^[A-Z0-9]{10}\\.${ios.bundleIdentifier.replace(/\./g, '\\.')}$`));
    expect(detail.components).toEqual([expect.objectContaining({ '/': PATH, '?': { s: '?*' } })]);
  });

  it('Android: one verified https filter for the path, and the site names the package', () => {
    const { android } = appJson.expo;
    const verified = android.intentFilters.filter(f => f.autoVerify);
    expect(verified).toHaveLength(1);
    expect(verified[0].data).toEqual([{ scheme: 'https', host: HOST, path: PATH }]);
    expect(assetlinks).toHaveLength(1);
    const [link] = assetlinks;
    expect(link.relation).toEqual(['delegate_permission/common.handle_all_urls']);
    expect(link.target.namespace).toBe('android_app');
    expect(link.target.package_name).toBe(android.package);
    expect(link.target.sha256_cert_fingerprints.length).toBeGreaterThan(0);
    for (const fp of link.target.sha256_cert_fingerprints) {
      expect(fp).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    }
  });
});
