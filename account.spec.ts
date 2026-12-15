import { describe, expect, it } from 'vitest';
import { bookmarksOf, progressOf, unfinished } from './account';

describe('bookmarksOf', () => {
	it('reads both shapes of the Merkliste, newest first', () => {
		const marks = bookmarksOf([
			{ id: 'a', type: 'VIDEO', eventDate: 1_700_000_000 },
			{ externalId: 'b', eventType: 'bookmark', eventDate: '2026-12-01T10:00:00Z' },
			{ id: 'c', type: 'SMART_COLLECTION', eventDate: 1_800_000_000_000 },
			{ eventType: 'bookmark' }
		]);
		expect(marks.map((mark) => mark.id)).toEqual(['c', 'b', 'a']);
		expect(marks[1].type).toBe('VIDEO');
	});
});

describe('progressOf', () => {
	it('keeps the latest entry per video and leaves finished ones out of continue watching', () => {
		const progress = progressOf([
			{ externalId: 'v1', currentPosition: 600, duration: 3000, eventDate: 3 },
			{ externalId: 'v1_dgs', currentPosition: 10, duration: 3000, eventDate: 1 },
			{ externalId: 'v2', currentPosition: 2990, duration: 3000, eventDate: 2 }
		]);
		expect(progress.map((entry) => entry.videoId)).toEqual(['v1', 'v2']);
		expect(unfinished(progress).map((entry) => entry.videoId)).toEqual(['v1']);
	});
});
