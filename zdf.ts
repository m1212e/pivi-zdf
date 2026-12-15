// ZDF's catalogue as this app sees it: every teaser the GraphQL API returns
// (a video, a show, a category, a theme page) becomes a `Tile`, and each page
// of the app (front page, live, A-Z, a category, a show's seasons, search) is
// one fetcher here. The parsing is kept apart from the transport (client.ts)
// so it can be tested against recorded answers.
import { graphql, siteConfig } from './client';
import * as Q from './queries';

// The front page's own curated collection, the one www.zdf.de renders at /.
export const FRONT_PAGE = 'mt2025-startseite-100';
// The id the recommendation clusters are asked for, the front page's.
const FRONT_PAGE_ID = '8c3f3656-ceff-48ed-a199-9e23c5a3d135';

export type VideoTile = {
	kind: 'video';
	id: string;
	canonical: string;
	title: string;
	// The show it belongs to, or the channel that made it.
	meta: string;
	image?: string;
	description?: string;
	durationSeconds?: number;
	editorialDate?: string;
	season?: number;
	episode?: number;
	live: boolean;
	// A livestream that hasn't started yet: when it does.
	startsAt?: string;
	// The channel id of a live stream (ZDF, ZDFneo, 3sat...), for its EPG.
	tvService?: string;
	seriesCanonical?: string;
	seriesId?: string;
	fskBlocked: boolean;
};

export type ShowTile = {
	kind: 'show';
	id: string;
	canonical: string;
	title: string;
	meta: string;
	image?: string;
	description?: string;
	collectionType: string;
	// A movie is a collection of one video, played straight from its card.
	movie?: { canonical: string; durationSeconds?: number };
	countSeasons?: number;
	countEpisodes?: number;
};

export type PageTile = {
	// A category (genre, form, channel), a theme page, the A-Z or the live page.
	kind: 'meta' | 'curated' | 'catalog' | 'live';
	id: string;
	canonical: string;
	title: string;
	image?: string;
};

export type Tile = VideoTile | ShowTile | PageTile;

export type Row = { title: string; tiles: Tile[] };

// --- parsing -----------------------------------------------------------------

type Layouts = { dim768X432?: string | null; original?: string | null };
type RawImage = { imageWithoutLogo?: { layouts?: Layouts | null } | null } | null;
type RawMedia = {
	ptmdTemplate?: string | null;
	duration?: number | null;
	liveMediaType?: string | null;
	tvService?: string | null;
};
type RawSchedule = { videoType?: string | null; editorialStart?: string | null; availableFrom?: string | null } | null;
type RawTeaser = {
	__typename?: string;
	id?: string;
	title?: string | null;
	canonical?: string;
	editorialDate?: string | null;
	currentMediaType?: string | null;
	collectionType?: string | null;
	infoText?: string | null;
	episodeInfo?: { seasonNumber?: number | null; episodeNumber?: number | null } | null;
	smartCollection?: { id?: string; title?: string | null; canonical?: string } | null;
	contentOwner?: { title?: string | null } | null;
	teaser?: (RawImage & { description?: string | null }) | null;
	availability?: { fskBlocked?: boolean | null } | null;
	currentMedia?: { nodes?: (RawMedia | null)[] | null } | null;
	countSeasons?: number | null;
	countEpisodes?: number | null;
	scheduledMedia?: RawSchedule | RawSchedule[] | null;
	video?: { canonical?: string; currentMedia?: { nodes?: (RawMedia | null)[] | null } | null } | null;
};

function imageOf(teaser: RawImage | undefined): string | undefined {
	const layouts = teaser?.imageWithoutLogo?.layouts;
	return layouts?.dim768X432 || layouts?.original || undefined;
}

function firstMedia(raw: { currentMedia?: { nodes?: (RawMedia | null)[] | null } | null }) {
	return raw.currentMedia?.nodes?.find((node) => node?.ptmdTemplate || node?.duration) ?? undefined;
}

const COLLECTION_TYPES: Record<string, string> = {
	SEASON_SERIES: 'Serie',
	HYBRID_BINGE_SERIES: 'Serie',
	MINI_SERIES: 'Miniserie',
	ENDLESS_SERIES: 'Serie',
	MOVIE: 'Film'
};

export function videoTile(raw: RawTeaser): VideoTile | undefined {
	if (!raw.id || !raw.canonical || !raw.title) return undefined;
	const media = firstMedia(raw);
	const schedules = Array.isArray(raw.scheduledMedia) ? raw.scheduledMedia : [raw.scheduledMedia];
	const schedule = schedules.find((entry) => entry?.videoType === 'LIVE');
	const startsAt = schedule?.editorialStart || schedule?.availableFrom || undefined;
	const playable = Boolean(media?.ptmdTemplate) || raw.currentMediaType === 'LIVE';
	// A livestream announced for later is kept (its card says when), any other
	// teaser without a stream can't be played and is left out.
	if (!playable && !(startsAt && Date.parse(startsAt) > Date.now() - 6 * 3600_000)) return undefined;
	const live = raw.currentMediaType === 'LIVE' || Boolean(media?.liveMediaType) || (!playable && Boolean(startsAt));
	return {
		kind: 'video',
		id: raw.id,
		canonical: raw.canonical,
		title: raw.title.trim(),
		meta: raw.smartCollection?.title?.trim() || raw.contentOwner?.title || 'ZDF',
		image: imageOf(raw.teaser ?? undefined),
		description: raw.teaser?.description ?? undefined,
		durationSeconds: media?.duration ?? undefined,
		editorialDate: raw.editorialDate ?? undefined,
		season: raw.episodeInfo?.seasonNumber ?? undefined,
		episode: raw.episodeInfo?.episodeNumber ?? undefined,
		live,
		startsAt: playable ? undefined : (startsAt ?? undefined),
		tvService: media?.tvService ?? undefined,
		seriesCanonical: raw.smartCollection?.canonical,
		seriesId: raw.smartCollection?.id,
		fskBlocked: raw.availability?.fskBlocked === true
	};
}

function showTile(raw: RawTeaser): ShowTile | undefined {
	if (!raw.id || !raw.canonical || !raw.title) return undefined;
	const type = raw.collectionType ?? '';
	const movieCanonical = raw.video?.canonical;
	return {
		kind: 'show',
		id: raw.id,
		canonical: raw.canonical,
		title: raw.title.trim(),
		meta: [COLLECTION_TYPES[type], raw.contentOwner?.title].filter(Boolean).join(' · ') || 'ZDF',
		image: imageOf(raw.teaser ?? undefined),
		description: raw.teaser?.description || raw.infoText || undefined,
		collectionType: type,
		movie: movieCanonical
			? { canonical: movieCanonical, durationSeconds: firstMedia(raw.video ?? {})?.duration ?? undefined }
			: undefined,
		countSeasons: raw.countSeasons ?? undefined,
		countEpisodes: raw.countEpisodes ?? undefined
	};
}

const PAGE_KINDS: Record<string, PageTile['kind']> = {
	MetaCollection: 'meta',
	CuratedCollection: 'curated',
	Catalog: 'catalog',
	LiveTv: 'live'
};

// One teaser of any kind, or undefined for what the TV can't open (external
// links, news articles, channel pages, teasers without a title).
export function tileOf(raw: RawTeaser | null | undefined): Tile | undefined {
	if (!raw?.__typename) return undefined;
	if (raw.__typename === 'Video') return videoTile(raw);
	if (raw.__typename.endsWith('SmartCollection')) return showTile(raw);
	const kind = PAGE_KINDS[raw.__typename];
	if (!kind || !raw.id || !raw.canonical || !raw.title) return undefined;
	return { kind, id: raw.id, canonical: raw.canonical, title: raw.title.trim(), image: imageOf(raw.teaser ?? undefined) };
}

export function tilesOf(raws: (RawTeaser | null)[] | null | undefined): Tile[] {
	const seen = new Set<string>();
	const tiles: Tile[] = [];
	for (const raw of raws ?? []) {
		const tile = tileOf(raw);
		if (!tile || seen.has(`${tile.kind}:${tile.id}`)) continue;
		seen.add(`${tile.kind}:${tile.id}`);
		tiles.push(tile);
	}
	return tiles;
}

// --- pages -------------------------------------------------------------------

type Connection = { nodes?: (RawTeaser | null)[] | null } | null | undefined;
type RawModule = {
	__typename?: string;
	title?: string | null;
	items?: Connection;
	configuration?: string | null;
	maxCluster?: number | null;
	maxTeaser?: number | null;
};

export type CuratedPage = {
	title: string;
	description?: string;
	hero: Tile[];
	// Rows in page order. A recommendation row (`configuration`) is filled
	// separately, by recommendations().
	rows: (Row & { configuration?: string; maxClusters?: number; maxTeasers?: number })[];
};

export function curatedPageOf(raw: {
	title?: string | null;
	teaser?: { description?: string | null } | null;
	heroModule?: { items?: Connection } | null;
	modules?: { nodes?: (RawModule | null)[] | null } | null;
}): CuratedPage {
	const rows: CuratedPage['rows'] = [];
	for (const module of raw.modules?.nodes ?? []) {
		if (!module) continue;
		if (module.__typename === 'DynamicHorizontalClusterList' && module.configuration) {
			rows.push({
				title: '',
				tiles: [],
				configuration: module.configuration,
				maxClusters: module.maxCluster ?? 1,
				maxTeasers: module.maxTeaser ?? 24
			});
			continue;
		}
		const tiles = tilesOf(module.items?.nodes);
		if (tiles.length > 0) rows.push({ title: module.title?.trim() || '', tiles });
	}
	return {
		title: raw.title?.trim() || 'ZDF',
		description: raw.teaser?.description ?? undefined,
		hero: tilesOf(raw.heroModule?.items?.nodes),
		rows
	};
}

export async function curatedPage(canonical: string): Promise<CuratedPage> {
	const data = await graphql<{ curatedCollectionByCanonical: Parameters<typeof curatedPageOf>[0] | null }>(
		Q.CURATED_PAGE,
		{ canonical }
	);
	if (!data.curatedCollectionByCanonical) throw new Error(`no page ${canonical}`);
	return curatedPageOf(data.curatedCollectionByCanonical);
}

export type UsageHistory = { plays: { id: string; timestamp: string; currentPosition: number }[] };

// What ZDF's recommender puts in one dynamic row: "Derzeit beliebt", "Märchen",
// and with a viewing history "Weil du ... geschaut hast".
export async function recommendations(
	configuration: string,
	maxClusters: number,
	maxTeasers: number,
	history?: UsageHistory
): Promise<Row[]> {
	const { appId } = await siteConfig();
	const data = await graphql<{
		clusterlist: { clusters?: { clusterLabel?: string | null; items?: (RawTeaser | null)[] | null }[] | null } | null;
	}>(Q.RECOMMENDATIONS, {
		configuration,
		collectionId: FRONT_PAGE_ID,
		maxClusters,
		maxTeasers,
		input: {
			appId,
			filters: {},
			pagination: { first: maxTeasers },
			user: { abGroup: 'none', userSegment: 'none' },
			...(history?.plays.length ? { usage: { history: { plays: history.plays, views: [] } } } : {})
		}
	});
	return (data.clusterlist?.clusters ?? [])
		.map((cluster) => ({ title: cluster.clusterLabel?.trim() || '', tiles: tilesOf(cluster.items) }))
		.filter((row) => row.title && row.tiles.length > 0);
}

export type LivePage = { channels: VideoTile[]; rows: Row[] };

export async function livePage(): Promise<LivePage> {
	const data = await graphql<{
		specialPageByCanonical: { heroModule?: { items?: Connection } | null; modules?: { nodes?: (RawModule | null)[] | null } | null } | null;
	}>(Q.LIVE_PAGE);
	const page = data.specialPageByCanonical;
	const channels = tilesOf(page?.heroModule?.items?.nodes).filter(
		(tile): tile is VideoTile => tile.kind === 'video'
	);
	const rows = (page?.modules?.nodes ?? [])
		.map((module) => ({ title: module?.title?.trim() || '', tiles: tilesOf(module?.items?.nodes) }))
		.filter((row) => row.title && row.tiles.length > 0);
	return { channels, rows };
}

export type NowOn = { title: string; begin: string; end: string };

// What runs right now on each channel, keyed by its tvService id.
export async function epgNow(channels: string[]): Promise<Map<string, NowOn>> {
	const now = new Date();
	const data = await graphql<{
		epg: { broadcaster?: { id?: string; now?: { title?: string; airtimeBegin?: string; airtimeEnd?: string } | null } | null }[] | null;
	}>(Q.EPG_NOW, {
		filter: {
			broadcasterIds: channels,
			from: now.toISOString(),
			to: new Date(now.getTime() + 60 * 60_000).toISOString()
		}
	});
	const result = new Map<string, NowOn>();
	for (const entry of data.epg ?? []) {
		const id = entry.broadcaster?.id;
		const on = entry.broadcaster?.now;
		if (id && on?.title) result.set(id, { title: on.title, begin: on.airtimeBegin ?? '', end: on.airtimeEnd ?? '' });
	}
	return result;
}

type PageInfo = { hasNextPage?: boolean | null; endCursor?: string | null } | null | undefined;

export type TilePage = { tiles: Tile[]; next?: string };

function nextCursor(info: PageInfo): string | undefined {
	return info?.hasNextPage && info.endCursor ? info.endCursor : undefined;
}

export type SearchPage = TilePage & { suggestions: string[] };

export async function search(query: string, after?: string): Promise<SearchPage> {
	const data = await graphql<{
		searchDocuments: {
			pageInfo?: PageInfo;
			suggestions?: { text?: string | null }[] | null;
			results?: { item?: RawTeaser | null }[] | null;
		} | null;
	}>(Q.SEARCH, { query, first: 48, after });
	const result = data.searchDocuments;
	return {
		tiles: tilesOf((result?.results ?? []).map((entry) => entry.item ?? null)),
		next: nextCursor(result?.pageInfo),
		suggestions: (result?.suggestions ?? []).flatMap((entry) => (entry.text ? [entry.text] : []))
	};
}

export type CatalogTab = { title: string; index: number };
export type CatalogPage = TilePage & { tabs: CatalogTab[] };

export async function catalog(tabIndex: number, after?: string): Promise<CatalogPage> {
	const data = await graphql<{
		specialPageByCanonical: {
			tabs?: { nodes?: { title?: string; index?: number; count?: number }[] | null } | null;
			content?: { pageInfo?: PageInfo; nodes?: (RawTeaser | null)[] | null } | null;
		} | null;
	}>(Q.CATALOG, { tabIndex, after });
	const page = data.specialPageByCanonical;
	return {
		tabs: (page?.tabs?.nodes ?? [])
			.filter((tab) => tab.title && typeof tab.index === 'number' && (tab.count ?? 1) > 0)
			.map((tab) => ({ title: tab.title!, index: tab.index! })),
		tiles: tilesOf(page?.content?.nodes),
		next: nextCursor(page?.content?.pageInfo)
	};
}

export type MetaTab = { id: string; label: string };
export type MetaPage = TilePage & { tabs: MetaTab[] };

// A category (a genre like Krimi, a form like Dokumentation) and its shows,
// optionally narrowed to one of its tabs.
export async function metaPage(id: string, tabId?: string, after?: string): Promise<MetaPage> {
	const { appId } = await siteConfig();
	const data = await graphql<{
		metaCollectionContent: {
			tabs?: { id?: string; label?: string }[] | null;
			pageInfo?: PageInfo;
			smartCollections?: (RawTeaser | null)[] | null;
		} | null;
	}>(Q.META_CONTENT, {
		id,
		input: {
			appId,
			pagination: { first: 48, after: after ?? null },
			user: { abGroup: 'none', userSegment: 'none' },
			tabId: tabId ?? null
		}
	});
	const page = data.metaCollectionContent;
	return {
		tabs: (page?.tabs ?? [])
			.filter((tab) => tab.id && tab.label)
			.map((tab) => ({ id: tab.id!, label: tab.label! })),
		tiles: tilesOf(page?.smartCollections),
		next: nextCursor(page?.pageInfo)
	};
}

// --- shows -------------------------------------------------------------------

export type Season = { number: number; title: string; count: number };

export type ShowPage = {
	show: ShowTile;
	seasons: Season[];
	seasonIndex: number;
	episodes: VideoTile[];
	next?: string;
};

// Shows that run on (a daily news show, a crime series with hundreds of
// episodes) list their newest episode first; a series with seasons reads from
// episode 1.
export function newestFirst(collectionType: string): boolean {
	return !['SEASON_SERIES', 'MINI_SERIES', 'HYBRID_BINGE_SERIES'].includes(collectionType);
}

type RawShow = RawTeaser & {
	seasonList?: { nodes?: ({ number?: number; title?: string | null; countEpisodes?: number | null } | null)[] | null };
	seasons?: { nodes?: ({ episodes?: { pageInfo?: PageInfo; nodes?: (RawTeaser | null)[] | null } | null } | null)[] | null };
};

export function showPageOf(raw: RawShow, seasonIndex: number): ShowPage | undefined {
	const show = showTile(raw);
	if (!show) return undefined;
	const seasons = (raw.seasonList?.nodes ?? [])
		.filter((season) => season && typeof season.number === 'number' && (season.countEpisodes ?? 0) > 0)
		.map((season) => ({
			number: season!.number!,
			title: season!.title?.trim() || `Staffel ${season!.number}`,
			count: season!.countEpisodes ?? 0
		}));
	const episodes = raw.seasons?.nodes?.[0]?.episodes;
	return {
		show,
		seasons,
		seasonIndex,
		episodes: (episodes?.nodes ?? []).flatMap((node) => (node ? (videoTile(node) ?? []) : [])),
		next: nextCursor(episodes?.pageInfo)
	};
}

async function fetchShow(canonical: string, seasonIndex: number, collectionType?: string, after?: string) {
	const sortBy =
		collectionType && newestFirst(collectionType)
			? [{ field: 'EDITORIAL_DATE', direction: 'DESC' }]
			: undefined;
	const data = await graphql<{ smartCollectionByCanonical: RawShow | null }>(Q.COLLECTION_PAGE, {
		canonical,
		seasonIndex,
		after,
		sortBy
	});
	return data.smartCollectionByCanonical;
}

// The season list ZDF sends is newest first. A season series opens on its
// first season, everything else on the newest.
function defaultSeason(collectionType: string, seasons: Season[]): number {
	if (newestFirst(collectionType) || seasons.length === 0) return 0;
	let lowest = 0;
	seasons.forEach((season, index) => {
		if (season.number < seasons[lowest].number) lowest = index;
	});
	return lowest;
}

// A show's page: its seasons and one season's episodes. Without a season the
// show opens on its default one, which needs a second request once the
// show's kind and season list are known.
export async function showPage(canonical: string, seasonIndex?: number, collectionType?: string): Promise<ShowPage> {
	let raw = await fetchShow(canonical, seasonIndex ?? 0, collectionType);
	let page = raw && showPageOf(raw, seasonIndex ?? 0);
	if (!page) throw new Error(`no show ${canonical}`);
	if (seasonIndex === undefined) {
		const index = defaultSeason(page.show.collectionType, page.seasons);
		const sortedAsNeeded = newestFirst(page.show.collectionType) === Boolean(collectionType && newestFirst(collectionType));
		if (index !== 0 || !sortedAsNeeded) {
			raw = await fetchShow(canonical, index, page.show.collectionType);
			page = (raw && showPageOf(raw, index)) ?? page;
		}
	}
	return page;
}

export async function moreEpisodes(page: ShowPage): Promise<ShowPage> {
	if (!page.next) return page;
	const raw = await fetchShow(page.show.canonical, page.seasonIndex, page.show.collectionType, page.next);
	const more = raw && showPageOf(raw, page.seasonIndex);
	if (!more) return { ...page, next: undefined };
	const seen = new Set(page.episodes.map((episode) => episode.id));
	return { ...page, episodes: [...page.episodes, ...more.episodes.filter((e) => !seen.has(e.id))], next: more.next };
}

// --- single items ---------------------------------------------------------------

export async function videoByCanonical(canonical: string): Promise<{ tile?: VideoTile; ptmd?: string }> {
	const data = await graphql<{ videoByCanonical: RawTeaser | null }>(Q.VIDEO_BY_CANONICAL, { canonical });
	const raw = data.videoByCanonical;
	if (!raw) return {};
	return { tile: videoTile(raw), ptmd: firstMedia(raw)?.ptmdTemplate ?? undefined };
}

export async function videosByIds(ids: string[]): Promise<VideoTile[]> {
	if (ids.length === 0) return [];
	const data = await graphql<{ videosByIds: (RawTeaser | null)[] | null }>(Q.VIDEOS_BY_IDS, { ids });
	return (data.videosByIds ?? []).flatMap((raw) => (raw ? (videoTile(raw) ?? []) : []));
}

export async function showById(id: string): Promise<ShowTile | undefined> {
	const data = await graphql<{ smartCollectionById: RawTeaser | null }>(Q.COLLECTION_BY_ID, { id });
	return data.smartCollectionById ? showTile(data.smartCollectionById) : undefined;
}
