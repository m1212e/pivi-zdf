// ZDF's mediathek, reverse-engineered the same way streamlink and yt-dlp do
// it (both have long-standing ZDF support): the API token rides inside
// www.zdf.de's Next.js payload as `apiAuthToken`, the player id comes from
// ngp.zdf.de's public player configuration, and each video's stream manifest
// (ptmd) lists HLS and mp4 formats behind `Api-Auth: Bearer <token>`.
//
// What the app browses is the front page's own payload: it embeds every video
// teaser (id, canonical, title, duration and ptmd template) as the data the
// page hydrates from, so no scraping of rendered HTML is needed. The token and
// the endpoints were verified against the live site.
export class ApiError extends Error {}

const PAGE_URL = 'https://www.zdf.de/';
const CONFIG_URL = 'https://ngp.zdf.de/configs/zdf/zdfmt25/configuration.json';
const TOKEN_RE = /apiAuthToken\\?":\\?"([A-Za-z0-9_-]+)/;
const USER_AGENT =
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

export type Video = {
	id: string;
	// The ptmd path is the video's stream manifest template, with a
	// {playerId} placeholder filled at resolve time.
	ptmdPath: string;
	title: string;
	durationSeconds?: number;
	live: boolean;
};

// --- token ----------------------------------------------------------------

let token: string | undefined;

async function apiToken(): Promise<string> {
	if (token) return token;
	const response = await fetch(PAGE_URL, {
		headers: { 'user-agent': USER_AGENT },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new ApiError(`zdf.de answered ${response.status}`);
	const match = TOKEN_RE.exec(await response.text());
	if (!match) throw new ApiError('zdf.de carries no API token');
	token = match[1];
	return token;
}

async function authorizedJson<T>(url: string): Promise<T> {
	const response = await fetch(url, {
		headers: { 'Api-Auth': `Bearer ${await apiToken()}`, 'user-agent': USER_AGENT },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new ApiError(`api.zdf.de answered ${response.status}`);
	return (await response.json()) as T;
}

// --- videos from the front page --------------------------------------------

// The front page payload escapes its JSON the Next.js way ("key" written with
// a backslash before every quote). Within one video teaser the fields follow
// each other in a fixed order (canonical, then its stream manifest template,
// duration, and the display title), so each teaser is read as the stretch of
// payload from its canonical up to the next one — robust against the nested
// objects around them. Non-video teasers carry no ptmd template and drop out.
export function videosOfPage(page: string): Video[] {
	const text = page.replaceAll('\\"', '"');
	const videos = new Map<string, Video>();
	// A video teaser opens with its id right before its canonical; rubric and
	// page nodes carry canonicals too, but not this adjacency. The teaser's
	// fields follow in a fixed order (manifest template, duration, title), so
	// the node is read as the stretch of payload up to the next video anchor.
	const anchors = [...text.matchAll(/"id":"([0-9a-f-]{36})","canonical":"([a-z0-9-]+)"/g)];
	for (let i = 0; i < anchors.length; i++) {
		const match = anchors[i];
		const start = match.index ?? 0;
		const end = i + 1 < anchors.length ? anchors[i + 1].index : text.length;
		const node = text.slice(start, end);
		const ptmdPath = /"ptmdTemplate":"([^"]+)"/.exec(node)?.[1];
		if (!ptmdPath || videos.has(match[1])) continue;
		const duration = /"duration":(\d+)/.exec(node)?.[1];
		videos.set(match[1], {
			id: match[1],
			ptmdPath,
			title: /"target_title":"([^"]+)"/.exec(node)?.[1] ?? match[2],
			durationSeconds: duration ? Number(duration) : undefined,
			live: /"liveMediaType":"/.test(node)
		});
	}
	return [...videos.values()];
}

export async function homeVideos(): Promise<Video[]> {
	// The RSC header is what the site's own client sends: the answer is then
	// the hydration payload with every teaser of the page in it (60+ videos),
	// not the shell HTML with only the hero.
	const response = await fetch(PAGE_URL, {
		headers: { 'user-agent': USER_AGENT, RSC: '1' },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new ApiError(`zdf.de answered ${response.status}`);
	return videosOfPage(await response.text());
}

// --- streams ----------------------------------------------------------------

type Ptmd = {
	priorityList?: {
		formitaeten?: {
			mimeType?: string;
			qualities?: {
				quality?: string;
				highestVerticalResolution?: number;
				audio?: { tracks?: { class?: string; uri?: string }[] };
			}[];
		}[];
	}[];
};

export type Stream = {
	// The HLS master, when the manifest lists one.
	hlsUrl?: string;
	// The mp4 with the highest vertical resolution, played as a single file.
	mp4Url?: string;
	mp4Height?: number;
};

// The playable formats of one manifest, keyed by their vertical resolution.
export function streamsOfPtmd(ptmd: Ptmd): Stream {
	let hlsUrl: string | undefined;
	let mp4Url: string | undefined;
	let mp4Height = 0;
	for (const priority of ptmd.priorityList ?? []) {
		for (const format of priority.formitaeten ?? []) {
			for (const quality of format.qualities ?? []) {
				for (const track of quality.audio?.tracks ?? []) {
					if (track.class !== 'main' || !track.uri) continue;
					if (format.mimeType === 'application/x-mpegURL' && quality.quality === 'auto') {
						hlsUrl ??= track.uri;
					} else if (format.mimeType === 'video/mp4') {
						const height = quality.highestVerticalResolution ?? 0;
						if (height >= mp4Height) {
							mp4Height = height;
							mp4Url = track.uri;
						}
					}
				}
			}
		}
	}
	return { hlsUrl, mp4Url, mp4Height };
}

// Resolves the streams of one video: the ptmd template's {playerId} is filled
// with the id from ngp.zdf.de's player configuration.
export async function streams(video: Video): Promise<Stream> {
	const config = await authorizedJson<{ ptmdPlayerId?: string }>(CONFIG_URL);
	const playerId = config.ptmdPlayerId;
	if (!playerId) throw new ApiError('no player id in the configuration');
	const ptmd = await authorizedJson<Ptmd>(`https://api.zdf.de${video.ptmdPath.replace('{playerId}', playerId)}`);
	return streamsOfPtmd(ptmd);
}
