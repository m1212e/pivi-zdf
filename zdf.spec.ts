import { describe, expect, it } from 'vitest';
import frontPage from './fixtures/frontPage.json';
import livePage from './fixtures/livePage.json';
import miniSeries from './fixtures/miniSeries.json';
import { tokenOfPage } from './client';
import { curatedPageOf, newestFirst, showPageOf, tileOf, tilesOf } from './zdf';

// Recorded answers of api.zdf.de/graphql (trimmed), so a change in ZDF's
// shapes shows up here and not on the TV.
describe('curatedPageOf', () => {
	it('reads the hero carousel and the rows of the front page', () => {
		const page = curatedPageOf(frontPage);
		expect(page.hero.length).toBeGreaterThan(0);
		expect(page.rows.length).toBeGreaterThan(0);
		for (const row of page.rows) {
			if (row.configuration) expect(row.tiles).toHaveLength(0);
			else expect(row.title).not.toBe('');
		}
		const tile = page.hero[0];
		expect(tile.title).toBeTruthy();
		expect(tile.image ?? '').toMatch(/^https:\/\//);
	});
});

describe('tileOf', () => {
	it('turns each teaser kind into its tile', () => {
		expect(tileOf({ __typename: 'MetaCollection', id: 'genre-10028', canonical: 'genre-10028', title: 'Krimi' })).toMatchObject({ kind: 'meta', id: 'genre-10028' });
		expect(tileOf({ __typename: 'Catalog', id: 'x', canonical: 'sendungen-100', title: 'A-Z' })).toMatchObject({ kind: 'catalog' });
		expect(tileOf({ __typename: 'ExternalLink', id: 'x', canonical: 'y', title: 'Out' })).toBeUndefined();
		const movie = tileOf({
			__typename: 'MovieSmartCollection',
			id: 'm',
			canonical: 'film-100',
			title: 'Ein Film',
			collectionType: 'MOVIE',
			contentOwner: { title: 'ZDF' },
			video: { canonical: 'film-video-100', currentMedia: { nodes: [{ duration: 5400 }] } }
		});
		expect(movie).toMatchObject({ kind: 'show', meta: 'Film · ZDF', movie: { canonical: 'film-video-100', durationSeconds: 5400 } });
	});

	it('keeps an announced livestream and drops a video without a stream', () => {
		const later = new Date(Date.now() + 3600_000).toISOString();
		const announced = tileOf({
			__typename: 'Video',
			id: 'v',
			canonical: 'spiel-100',
			title: 'Handball',
			currentMediaType: 'NOVIDEO',
			scheduledMedia: { videoType: 'LIVE', editorialStart: null, availableFrom: later }
		});
		expect(announced).toMatchObject({ kind: 'video', live: true, startsAt: later });
		expect(tileOf({ __typename: 'Video', id: 'v', canonical: 'x', title: 'Nothing', currentMediaType: 'NOVIDEO' })).toBeUndefined();
	});

	it('drops duplicates', () => {
		const meta = { __typename: 'MetaCollection', id: 'a', canonical: 'a', title: 'A' };
		expect(tilesOf([meta, meta, null])).toHaveLength(1);
	});
});

describe('live page', () => {
	it('lists the channels with their EPG ids', () => {
		const channels = tilesOf(livePage.heroModule.items.nodes);
		expect(channels[0]).toMatchObject({ kind: 'video', live: true });
		expect(channels[0].kind === 'video' && channels[0].tvService).toBeTruthy();
	});
});

describe('showPageOf', () => {
	it('reads the seasons and the episodes of a show', () => {
		const page = showPageOf(miniSeries, 0)!;
		expect(page.show.collectionType).toBe('MINI_SERIES');
		expect(page.seasons[0].count).toBeGreaterThan(0);
		expect(page.episodes.length).toBeGreaterThan(0);
		expect(page.episodes[0]).toMatchObject({ kind: 'video', seriesCanonical: 'tatort-syrien-100' });
	});

	it('reads daily shows newest first and series in order', () => {
		expect(newestFirst('ENDLESS_SERIES')).toBe(true);
		expect(newestFirst('DEFAULT_WITH_SECTIONS')).toBe(true);
		expect(newestFirst('SEASON_SERIES')).toBe(false);
	});
});

describe('tokenOfPage', () => {
	it('finds the token and the app id in the escaped page payload', () => {
		const page = 'x \\"apiAuthToken\\":\\"abc123\\", \\"personalization\\":{\\"abGroupUrl\\":\\"u\\",\\"appId\\":\\"zdf-web-1\\"}';
		expect(tokenOfPage(page)).toEqual({ token: 'abc123', appId: 'zdf-web-1' });
		expect(() => tokenOfPage('nothing')).toThrow();
	});
});
