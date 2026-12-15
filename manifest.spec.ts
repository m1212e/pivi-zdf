import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appManifestSchema } from '@pivi/sdk/manifest';

// The manifest ships as an image label and the host refuses an image whose
// label doesn't validate, so a typo here is an uninstallable app.
describe('the ZDF Mediathek app manifest', () => {
	const manifest = appManifestSchema.parse(JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')));

	it('validates against the schema the host uses', () => {
		expect(manifest.id).toBe('zdf');
	});

	it('declares what the app actually does', () => {
		expect(manifest.features).toEqual(['dashboard', 'screen', 'playback']);
		expect(manifest.entryScreenId).toBe('browse');
	});

	it('lists every host the app contacts', () => {
		const domains = manifest.network?.domains ?? [];
		// The site and its APIs, the subtitle and image hosts, ZDF's CDNs, and the
		// ARD CDNs that serve the ARD productions the Mediathek mirrors.
		for (const host of ['www.zdf.de', 'api.zdf.de', 'ngp.zdf.de', 'utstreaming.zdf.de', 'epg-image.zdf.de', '*.akamaized.net', '*.ard-mcdn.de', '*.daserste.de']) {
			expect(domains).toContain(host);
		}
		expect(manifest.permissions).toContain('storage');
	});
});
