// From a video's stream manifest (ZDF calls it ptmd) to what pivi's player
// plays: the HLS master of the main audio track (the player picks the variant
// itself), an mp4 as a single-file fallback, and the WebVTT subtitles ZDF
// publishes next to its EBU-TT ones.
import type { ResolvedStream, SubtitleTrack } from '@pivi/sdk/protocol';
import { API_BASE, ApiError, apiJson, ptmdPlayerId } from './client';

type Track = { class?: string; language?: string; uri?: string };
type Quality = { quality?: string; highestVerticalResolution?: number; audio?: { tracks?: Track[] } };
export type Ptmd = {
	captions?: { language?: string; class?: string; format?: string; uri?: string }[];
	priorityList?: { formitaeten?: { mimeType?: string; qualities?: Quality[] }[] }[];
};

export type Formats = {
	hlsUrl?: string;
	mp4Url?: string;
	mp4Height?: number;
	subtitles: SubtitleTrack[];
};

const LANGUAGES: Record<string, { tag: string; label: string }> = {
	deu: { tag: 'de', label: 'Deutsch' },
	eng: { tag: 'en', label: 'English' },
	fra: { tag: 'fr', label: 'Français' }
};

// `main` is the regular audio, `ad` audio description; the main track is the
// one to play, the HLS master carries the other as a second audio rendition.
function mainTracks(quality: Quality): Track[] {
	const tracks = quality.audio?.tracks ?? [];
	const main = tracks.filter((track) => track.class === 'main' && track.uri);
	return main.length > 0 ? main : tracks.filter((track) => track.class !== 'ad' && track.uri);
}

export function formatsOfPtmd(ptmd: Ptmd): Formats {
	let hlsUrl: string | undefined;
	let hlsRank = -1;
	let mp4Url: string | undefined;
	let mp4Height = -1;
	// HLS qualities name the variant set: `auto` is the full ladder, the others
	// cap it. The fullest one wins.
	const hlsRanks: Record<string, number> = { auto: 5, fhd: 4, veryhigh: 3, high: 2, med: 1, low: 0 };
	for (const priority of ptmd.priorityList ?? []) {
		for (const format of priority.formitaeten ?? []) {
			for (const quality of format.qualities ?? []) {
				const track = mainTracks(quality)[0];
				if (!track?.uri) continue;
				if (format.mimeType === 'application/x-mpegURL') {
					const rank = hlsRanks[quality.quality ?? ''] ?? 0;
					if (rank > hlsRank) {
						hlsRank = rank;
						hlsUrl = track.uri;
					}
				} else if (format.mimeType === 'video/mp4') {
					const height = quality.highestVerticalResolution ?? 0;
					if (height > mp4Height) {
						mp4Height = height;
						mp4Url = track.uri;
					}
				}
			}
		}
	}
	const subtitles: SubtitleTrack[] = [];
	for (const caption of ptmd.captions ?? []) {
		if (caption.format !== 'webvtt' || !caption.uri?.startsWith('https://')) continue;
		if (subtitles.some((track) => track.url === caption.uri)) continue;
		const language = LANGUAGES[caption.language ?? 'deu'] ?? { tag: caption.language ?? 'de', label: caption.language ?? 'Deutsch' };
		subtitles.push({
			language: language.tag,
			label: caption.class === 'hoh' ? `${language.label} (Untertitel)` : language.label,
			kind: 'caption',
			url: caption.uri,
			format: 'vtt'
		});
	}
	return { hlsUrl, mp4Url, mp4Height: mp4Url ? mp4Height : undefined, subtitles };
}

// The video heights an HLS master offers, for the player's quality picker.
export function heightsOfMaster(master: string): number[] {
	const heights = new Set<number>();
	for (const match of master.matchAll(/RESOLUTION=\d+x(\d+)/g)) heights.add(Number(match[1]));
	return [...heights].sort((a, b) => b - a);
}

async function masterHeights(url: string): Promise<number[]> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
		return response.ok ? heightsOfMaster(await response.text()) : [];
	} catch {
		return [];
	}
}

export async function fetchPtmd(template: string): Promise<Ptmd> {
	const playerId = await ptmdPlayerId();
	return apiJson<Ptmd>(`${API_BASE}${template.replace('{playerId}', playerId)}`);
}

export async function resolvePtmd(
	template: string,
	info: { title: string; durationSeconds?: number; live: boolean }
): Promise<ResolvedStream> {
	let ptmd: Ptmd;
	try {
		ptmd = await fetchPtmd(template);
	} catch (err) {
		// ZDF answers 403 outside Germany for content it only licensed there.
		if (err instanceof ApiError && (err.status === 403 || err.status === 451)) {
			throw new Error('This video is only available in Germany.');
		}
		throw err;
	}
	const formats = formatsOfPtmd(ptmd);
	const common = {
		vcodec: 'h264',
		title: info.title,
		duration: info.live ? 0 : (info.durationSeconds ?? 0),
		...(info.live ? { live: true, controls: { seek: false, seekButtons: false } } : {}),
		...(formats.subtitles.length > 0 ? { subtitleTracks: formats.subtitles } : {})
	};
	if (formats.hlsUrl) {
		const qualities = await masterHeights(formats.hlsUrl);
		return {
			...common,
			videoUrl: formats.hlsUrl,
			videoContainer: 'hls',
			...(qualities.length > 0 ? { qualities } : {})
		};
	}
	if (formats.mp4Url) return { ...common, videoUrl: formats.mp4Url, videoContainer: 'mp4' };
	throw new Error('This video has no stream the TV can play.');
}
