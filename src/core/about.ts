import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { About, ThirdPartyPackage } from '../shared/api-types.ts';

/**
 * What the "About" page shows: the version, every third-party package that ships with
 * LUDYN with its license, and the provenance record.
 *
 * `resourcesDir` holds the files produced at build time by scripts/licenses.mjs
 * (third-party-licenses.json, THIRD-PARTY-NOTICES.txt) and a copy of PROVENANCE.md.
 */
export function readAbout(appVersion: string, resourcesDir: string | undefined, commit = ''): About {
  const read = (name: string): string | null => {
    if (!resourcesDir) return null;
    const file = path.join(resourcesDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };

  let packages: ThirdPartyPackage[] = [];
  let fontLicenses: string[] = [];
  const listing = read('third-party-licenses.json');
  if (listing) {
    try {
      const parsed = JSON.parse(listing) as {
        packages?: Array<{ name: string; version: string; license: string | string[]; repository?: string }>;
        fonts?: Array<{ licenseFile: string }>;
      };
      packages = (parsed.packages ?? []).map((entry) => ({
        name: entry.name,
        version: entry.version,
        license: [entry.license].flat().join(', '),
        repository: entry.repository ?? '',
      }));
      fontLicenses = (parsed.fonts ?? []).map((font) => path.basename(font.licenseFile));
    } catch {
      packages = [];
    }
  }

  return {
    appVersion,
    commit,
    packages,
    fontLicenses,
    notices: read('THIRD-PARTY-NOTICES.txt'),
    provenance: read('PROVENANCE.md'),
  };
}
