import { describe, expect, it } from 'vitest';
import { streamsOfPtmd, videosOfPage } from './api';

// A stretch of www.zdf.de's front page payload the way it arrives over the
// wire: JSON with a backslash before every quote, two video teasers and one
// page teaser in between. The video id sits before its canonical, as in the
// live payload; the second video carries none, so its canonical doubles as
// its id.
const PAGE = [
	'{"id":"227409a7-e367-47be-94d7-dc9d1ab1d1fb",',
	'"canonical":"tokio-hotel-100","currentMedia":{"nodes":[{"ptmdTemplate":"/tmd/2/{playerId}/vod/ptmd/mediathek/tokio/1","duration":30}]},',
	'"tracking":{"piano":{"click":{"target_title":"Tokio Hotel"}}}} ',
	'{"canonical":"seite-100","title":"A page, not a video"} ',
	'{"id":"302ad6d8-4e8c-4b9e-b3e5-9f2b6c1a1234","canonical":"single-bells-100","currentMedia":{"nodes":[{"ptmdTemplate":"/tmd/2/{playerId}/vod/ptmd/mediathek/bells/2","liveMediaType":"LINEAR"}]},',
	'"tracking":{"piano":{"click":{"target_title":"Single Bells"}}}'
].map((chunk) => chunk.replaceAll('"', '\\"')).join('');

describe('videosOfPage', () => {
	it('reads the video teasers out of the escaped payload', () => {
		const videos = videosOfPage(PAGE);
		expect(videos).toHaveLength(2);
		expect(videos[0]).toMatchObject({
			id: '227409a7-e367-47be-94d7-dc9d1ab1d1fb',
			title: 'Tokio Hotel',
			durationSeconds: 30,
			live: false
		});
		expect(videos[0].ptmdPath).toBe('/tmd/2/{playerId}/vod/ptmd/mediathek/tokio/1');
		expect(videos[1]).toMatchObject({ title: 'Single Bells', live: true, id: '302ad6d8-4e8c-4b9e-b3e5-9f2b6c1a1234' });
	});

	it('skips teasers without a stream manifest', () => {
		const videos = videosOfPage('\\\"canonical\\":\\\"seite-100\\\"');
		expect(videos).toHaveLength(0);
	});
});

describe('streamsOfPtmd', () => {
	it('picks the HLS master and the best mp4', () => {
		const stream = streamsOfPtmd({
			priorityList: [
				{
					formitaeten: [
						{
							mimeType: 'application/x-mpegURL',
							qualities: [{ quality: 'auto', audio: { tracks: [{ class: 'main', uri: 'https://zdfvod.akamaized.net/master.m3u8' }] } }]
						},
						{
							mimeType: 'video/mp4',
							qualities: [
								{ quality: 'high', highestVerticalResolution: 720, audio: { tracks: [{ class: 'main', uri: 'https://rodlzdf-a.akamaihd.net/720.mp4' }] } },
								{ quality: 'veryhigh', highestVerticalResolution: 1080, audio: { tracks: [{ class: 'main', uri: 'https://rodlzdf-a.akamaihd.net/1080.mp4' }] } },
								{ quality: 'audio-described', audio: { tracks: [{ class: 'ad', uri: 'https://rodlzdf-a.akamaihd.net/ad.mp4' }] } }
							]
						}
					]
				}
			]
		});
		expect(stream.hlsUrl).toBe('https://zdfvod.akamaized.net/master.m3u8');
		expect(stream.mp4Url).toBe('https://rodlzdf-a.akamaihd.net/1080.mp4');
		expect(stream.mp4Height).toBe(1080);
	});
});
