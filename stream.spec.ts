import { describe, expect, it } from 'vitest';
import ptmd from './fixtures/ptmd.json';
import { formatsOfPtmd, heightsOfMaster } from './stream';

describe('formatsOfPtmd', () => {
	it('picks the full HLS ladder of the main audio, the best mp4 and the WebVTT subtitles', () => {
		const formats = formatsOfPtmd(ptmd);
		expect(formats.hlsUrl).toMatch(/master\.m3u8/);
		expect(formats.hlsUrl).toContain('audiotrack=0:deu:TV%20Ton');
		expect(formats.subtitles).toHaveLength(1);
		expect(formats.subtitles[0]).toMatchObject({ language: 'de', format: 'vtt', kind: 'caption' });
		expect(formats.subtitles[0].url).toMatch(/\.vtt$/);
	});

	it('takes an mp4 when there is no HLS', () => {
		const formats = formatsOfPtmd({
			priorityList: [
				{
					formitaeten: [
						{
							mimeType: 'video/mp4',
							qualities: [
								{ highestVerticalResolution: 720, audio: { tracks: [{ class: 'main', uri: 'https://a/720.mp4' }] } },
								{ highestVerticalResolution: 1080, audio: { tracks: [{ class: 'main', uri: 'https://a/1080.mp4' }, { class: 'ad', uri: 'https://a/ad.mp4' }] } }
							]
						}
					]
				}
			]
		});
		expect(formats).toMatchObject({ hlsUrl: undefined, mp4Url: 'https://a/1080.mp4', mp4Height: 1080 });
	});
});

describe('heightsOfMaster', () => {
	it('lists each variant height once, highest first', () => {
		const master = '#EXT-X-STREAM-INF:RESOLUTION=480x270\na\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nb\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nc';
		expect(heightsOfMaster(master)).toEqual([1080, 270]);
	});
});
