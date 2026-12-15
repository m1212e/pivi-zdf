// Entry point of the ZDF Mediathek app: speaks the host protocol over
// stdin/stdout (see @pivi/sdk/protocol.ts) and builds one screen, `browse`,
// the way www.zdf.de is laid out: a sidebar (search, home, live TV,
// categories, A-Z, Mein ZDF) and a content area. Shows, categories and theme
// pages open inside the content area, on a stack the Back button walks down.
//
// A card plays through the shared player with the session id `v:<canonical>`
// (a video's canonical name on zdf.de), which resolveStream turns into its
// stream manifest. The `context` of an episode's card is its show, which is
// how resolveNext finds the following episode.
import { defineApp } from '@pivi/sdk/app';
import type { HomeCard } from '@pivi/sdk/dashboard';
import type { HostIcon } from '@pivi/sdk/icons';
import { hasStorage, readJson, storagePath, writeJson } from '@pivi/sdk/storage';
import type { UiNode } from '@pivi/sdk/ui';
import type { PlaybackProgress } from '@pivi/sdk/protocol';
import * as account from './account';
import { isWatched, ProgressStore, resumePosition } from './progress';
import { messagesFor, type Messages } from './i18n';
import { resolvePtmd } from './stream';
import * as zdf from './zdf';
import type { CuratedPage, NowOn, Row, ShowPage, Tile, TilePage, VideoTile } from './zdf';

const SCREEN_ID = 'browse';
const SIDEBAR_WIDTH = '14rem';
const DASHBOARD_CARDS = 20;
const SKELETONS = 5;
const SEARCH_DELAY_MS = 400;
const REGISTER_URL = 'https://www.zdf.de/mein-zdf';
// The front page's own "Kategorien" row is the categories page of the app.
const CATEGORIES_ROW = 'Kategorien';
// The front page's recommendation row that only makes sense signed in; the
// app shows the account's own continue-watching row in its place.
const CONTINUE_CONFIG = 'weiterschauen';

let t: Messages = messagesFor('de');

function log(level: 'info' | 'warn' | 'error', message: string) {
	console.error(`[${level}] ${message}`);
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// --- state ---------------------------------------------------------------

type Section = 'home' | 'live' | 'categories' | 'az' | 'mine' | 'search';

type Detail =
	| { kind: 'show'; canonical: string; title: string; collectionType?: string; page?: ShowPage; seasonIndex?: number }
	| { kind: 'meta'; id: string; title: string; tabId?: string; page?: zdf.MetaPage }
	| { kind: 'curated'; canonical: string; title: string; page?: CuratedPage };

let section: Section = 'home';
// What is open on top of the section, the last entry shown.
let stack: Detail[] = [];

let home: CuratedPage | undefined;
// Filled recommendation rows of the front page, by their configuration.
const recommended = new Map<string, Row[]>();
let live: zdf.LivePage | undefined;
let nowOn = new Map<string, NowOn>();
let azTab = 0;
let az: zdf.CatalogPage | undefined;
let searchState: { query: string; page?: zdf.SearchPage } | undefined;
let typing: { text: string; page?: zdf.SearchPage } | undefined;
let suggestions: string[] = [];
let recent: string[] = [];

// Signed in: the Merkliste and the account's unfinished videos.
let bookmarkTiles: Tile[] | undefined;
let continueTiles: { tile: VideoTile; progress: number }[] | undefined;
// Watch progress by video id, for the bars on any card.
const progressById = new Map<string, number>();
let signInForm = { email: '', password: '', busy: false, error: '' };

// Keys whose last load failed, and keys loading their next page.
const failed = new Set<string>();
const loadingMore = new Set<string>();

// Every tile shown on screen, by the key its event carries, so an event
// knows what was selected (a show's title before its page loaded, say).
const tiles = new Map<string, Tile>();

// --- rendering helpers ------------------------------------------------------

function durationBadge(seconds: number | undefined): string | undefined {
	if (!seconds) return undefined;
	return t.minutes(Math.max(1, Math.round(seconds / 60)));
}

const dateFormat = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });

const startFormat = new Intl.DateTimeFormat('de-DE', {
	weekday: 'short',
	day: 'numeric',
	month: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'Europe/Berlin'
});

function videoMeta(tile: VideoTile, inShow: boolean): string {
	if (tile.startsAt) return t.startsAt(startFormat.format(new Date(tile.startsAt)));
	if (!inShow) return tile.meta === tile.title ? 'ZDF' : tile.meta;
	if (tile.episode) return t.episode(tile.season, tile.episode);
	return tile.editorialDate ? dateFormat.format(new Date(tile.editorialDate)) : tile.meta;
}

function videoCard(tile: VideoTile, inShow = false): UiNode {
	tiles.set(`video:${tile.id}`, tile);
	const progress = progressById.get(tile.id);
	return {
		type: 'mediaCard',
		title: tile.title,
		meta: tile.fskBlocked ? t.fsk : videoMeta(tile, inShow),
		image: tile.image ?? '',
		badge: tile.startsAt ? t.soonBadge : tile.live ? t.liveBadge : durationBadge(tile.durationSeconds),
		...(progress ? { progress } : {}),
		action: { type: 'session', sessionId: `v:${tile.canonical}`, context: tile.seriesCanonical }
	};
}

function tileCard(tile: Tile): UiNode {
	if (tile.kind === 'video') return videoCard(tile);
	if (tile.kind === 'show') {
		tiles.set(`show:${tile.canonical}`, tile);
		const card = { type: 'mediaCard' as const, title: tile.title, meta: tile.meta, image: tile.image ?? '' };
		// A movie plays from its card, like a single video.
		if (tile.movie) {
			return {
				...card,
				badge: durationBadge(tile.movie.durationSeconds),
				action: { type: 'session', sessionId: `v:${tile.movie.canonical}` }
			};
		}
		return { ...card, stacked: true, onSelect: `show:${tile.canonical}` };
	}
	const key = tile.kind === 'meta' ? `meta:${tile.id}` : `${tile.kind}:${tile.canonical}`;
	tiles.set(key, tile);
	const onSelect = tile.kind === 'catalog' ? 'nav:az' : tile.kind === 'live' ? 'nav:live' : key;
	return { type: 'mediaCard', title: tile.title, meta: 'ZDF', image: tile.image ?? '', onSelect };
}

function shelf(row: Row): UiNode {
	return { type: 'shelf', title: row.title, children: row.tiles.map(tileCard) };
}

function grid(cards: UiNode[], title?: string, moreEvent?: string): UiNode {
	return {
		type: 'container',
		direction: 'row',
		wrap: true,
		title,
		onReachEnd: moreEvent,
		children: [
			...cards,
			...(moreEvent ? Array.from({ length: SKELETONS }, (): UiNode => ({ type: 'skeleton' })) : [])
		]
	};
}

function statusMessage(text: string, retry?: string, icon: HostIcon = 'tv'): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		children: [
			{ type: 'icon', path: icon, size: 'large' },
			{ type: 'text', value: text, variant: 'headline' },
			...(retry ? [{ type: 'button', label: t.tryAgain, size: 'lg', onSelect: retry } as UiNode] : [])
		]
	};
}

function pending(key: string): UiNode {
	return failed.has(key) ? statusMessage(t.loadFailed, `retry:${key}`, 'alert') : { type: 'spinner' };
}

function heroOf(tile: Tile): UiNode | undefined {
	const description = tile.kind === 'video' || tile.kind === 'show' ? (tile.description ?? '') : '';
	if (tile.kind === 'video') {
		if (tile.startsAt) return undefined;
		return {
			type: 'hero',
			title: tile.title,
			description,
			image: tile.image,
			source: 'ZDF',
			action: { type: 'session', sessionId: `v:${tile.canonical}`, context: tile.seriesCanonical }
		};
	}
	if (tile.kind === 'show') {
		// The hero's button can only play, so a show (which opens a page) is
		// left to its card in the highlights row.
		if (!tile.movie) return undefined;
		return {
			type: 'hero',
			title: tile.title,
			description,
			image: tile.image,
			source: tile.meta,
			action: { type: 'session', sessionId: `v:${tile.movie.canonical}` }
		};
	}
	return undefined;
}

// A curated page: a hero banner on top when the first highlight can play,
// the highlights as a row, then the page's own rows.
function curatedView(page: CuratedPage, extraRows: Row[] = []): UiNode {
	const children: UiNode[] = [];
	const hero = page.hero.map(heroOf).find(Boolean);
	if (hero) children.push(hero);
	if (page.hero.length > 0) children.push(shelf({ title: t.highlights, tiles: page.hero }));
	for (const row of page.rows) {
		if (row.configuration) {
			if (row.configuration === CONTINUE_CONFIG) {
				if (continueTiles?.length) children.push(continueShelf());
				continue;
			}
			for (const filled of recommended.get(row.configuration) ?? []) children.push(shelf(filled));
			continue;
		}
		children.push(shelf(row));
	}
	for (const row of extraRows) children.push(shelf(row));
	return { type: 'container', direction: 'column', children };
}

function continueShelf(): UiNode {
	return {
		type: 'shelf',
		title: t.continueWatching,
		children: (continueTiles ?? []).map(({ tile }) => videoCard(tile))
	};
}

// --- sections ------------------------------------------------------------

function homeView(): UiNode {
	if (!home) return pending('home');
	return curatedView(home);
}

function channelCard(tile: VideoTile): UiNode {
	const now = tile.tvService ? nowOn.get(tile.tvService) : undefined;
	const name = tile.title.replace(/\s*(im\s+)?Livestream$/i, '');
	return {
		type: 'mediaCard',
		title: now ? now.title : tile.title,
		meta: now ? `${name} · ${t.nowOn} ${clock(now.begin)}–${clock(now.end)}` : name,
		image: tile.image ?? '',
		badge: t.liveBadge,
		action: { type: 'session', sessionId: `v:${tile.canonical}` }
	};
}

function clock(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
}

function liveView(): UiNode {
	if (!live) return pending('live');
	return {
		type: 'container',
		direction: 'column',
		children: [grid(live.channels.map(channelCard), t.channels), ...live.rows.map(shelf)]
	};
}

function categoriesView(): UiNode {
	if (!home) return pending('home');
	const row = home.rows.find((entry) => entry.title === CATEGORIES_ROW);
	if (!row) return statusMessage(t.empty);
	return grid(row.tiles.filter((tile) => tile.kind !== 'catalog').map(tileCard), t.categories);
}

function tabButtons<T>(items: T[], label: (item: T) => string, selected: (item: T) => boolean, event: (item: T) => string): UiNode {
	return {
		type: 'container',
		direction: 'row',
		wrap: true,
		children: items.map((item) => ({
			type: 'button',
			label: label(item),
			size: 'sm',
			variant: selected(item) ? 'solid' : 'soft',
			onSelect: event(item)
		}))
	};
}

function pagedTiles(page: TilePage | undefined, key: string, title?: string): UiNode {
	if (!page) return pending(key);
	if (page.tiles.length === 0) return statusMessage(t.empty);
	return grid(page.tiles.map(tileCard), title, page.next ? `more:${key}` : undefined);
}

function azView(): UiNode {
	const children: UiNode[] = [];
	if (az?.tabs.length) {
		children.push(tabButtons(az.tabs, (tab) => tab.title, (tab) => tab.index === azTab, (tab) => `az:${tab.index}`));
	}
	children.push(pagedTiles(az, 'az'));
	return { type: 'container', direction: 'column', title: t.az, children };
}

function recentView(): UiNode {
	if (recent.length === 0) return statusMessage(t.typeToSearch, undefined, 'search');
	return {
		type: 'container',
		direction: 'column',
		title: t.recentSearches,
		children: recent.map((query, index): UiNode => ({ type: 'button', label: query, icon: 'history', onSelect: `recent:${index}` }))
	};
}

function resultsView(query: string, page: zdf.SearchPage | undefined, key: string): UiNode {
	if (!page) {
		if (failed.has(key)) return pending(key);
		return grid(Array.from({ length: SKELETONS * 2 }, (): UiNode => ({ type: 'skeleton' })), t.resultsFor(query));
	}
	if (page.tiles.length === 0) return statusMessage(t.noResults(query), undefined, 'search');
	return grid(page.tiles.map(tileCard), t.resultsFor(query), page.next ? `more:${key}` : undefined);
}

function searchView(): UiNode {
	if (typing) return typing.text ? resultsView(typing.text, typing.page, 'typing') : recentView();
	if (!searchState) return recentView();
	return resultsView(searchState.query, searchState.page, 'search');
}

function signInView(): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		panel: true,
		children: [
			{ type: 'icon', path: 'user', size: 'large' },
			{ type: 'text', value: t.signInTitle, variant: 'headline' },
			{ type: 'text', value: t.signInHint, variant: 'body' },
			{ type: 'textInput', label: t.email, placeholder: 'name@example.de', onInput: 'form:email', onSubmit: 'form:email' },
			{ type: 'textInput', label: t.password, secret: true, onInput: 'form:password', onSubmit: 'signIn' },
			...(signInForm.error ? [{ type: 'text', value: signInForm.error, variant: 'body' } as UiNode] : []),
			signInForm.busy
				? { type: 'spinner', label: t.signingIn }
				: { type: 'button', label: t.signIn, variant: 'solid', size: 'lg', onSelect: 'signIn' },
			{ type: 'button', label: t.register, variant: 'soft', action: { type: 'openOnPhone', url: REGISTER_URL } },
			...(hasStorage() ? [] : [{ type: 'text', value: t.noStorage, variant: 'body' } as UiNode])
		]
	};
}

function mineView(): UiNode {
	if (!account.isSignedIn()) return signInView();
	const children: UiNode[] = [];
	if (continueTiles?.length) children.push(continueShelf());
	if (!bookmarkTiles) children.push(pending('mine'));
	else if (bookmarkTiles.length === 0) children.push(statusMessage(t.noBookmarks, undefined, 'bookmark'));
	else children.push(grid(bookmarkTiles.map(tileCard), t.bookmarks));
	return { type: 'container', direction: 'column', children };
}

function sectionView(): UiNode {
	switch (section) {
		case 'home':
			return homeView();
		case 'live':
			return liveView();
		case 'categories':
			return categoriesView();
		case 'az':
			return azView();
		case 'mine':
			return mineView();
		case 'search':
			return searchView();
	}
}

// --- details --------------------------------------------------------------

function backButton(): UiNode {
	// In a row of its own so the column doesn't stretch it.
	return {
		type: 'container',
		direction: 'row',
		children: [{ type: 'button', label: t.back, icon: 'arrow-left', variant: 'soft', size: 'md', onSelect: 'back' }]
	};
}

function detailKey(detail: Detail): string {
	return detail.kind === 'meta' ? `meta:${detail.id}` : `${detail.kind}:${detail.canonical}`;
}

function showView(detail: Extract<Detail, { kind: 'show' }>): UiNode[] {
	const page = detail.page;
	const header: UiNode[] = [{ type: 'text', value: page?.show.title ?? detail.title, variant: 'display' }];
	if (page?.show.description) header.push({ type: 'text', value: page.show.description, variant: 'body', lines: 3 });
	if (!page) return [...header, pending(detailKey(detail))];
	const children = [...header];
	if (page.seasons.length > 1) {
		children.push(
			tabButtons(
				page.seasons.map((season, index) => ({ season, index })),
				({ season }) => season.title,
				({ index }) => index === page.seasonIndex,
				({ index }) => `season:${index}`
			)
		);
	}
	if (failed.has(`season:${detail.canonical}`)) children.push(pending(`season:${detail.canonical}`));
	else if (detail.seasonIndex !== undefined && detail.seasonIndex !== page.seasonIndex) children.push({ type: 'spinner' });
	else if (page.episodes.length === 0) children.push(statusMessage(t.empty));
	else {
		children.push(
			grid(
				page.episodes.map((episode) => videoCard(episode, true)),
				page.seasons[page.seasonIndex]?.title ?? t.episodes,
				page.next ? `more:${detailKey(detail)}` : undefined
			)
		);
	}
	return children;
}

function metaView(detail: Extract<Detail, { kind: 'meta' }>): UiNode[] {
	const children: UiNode[] = [{ type: 'text', value: detail.title, variant: 'display' }];
	const page = detail.page;
	if (page && page.tabs.length > 1) {
		children.push(
			tabButtons(
				page.tabs,
				(tab) => tab.label,
				(tab) => tab.id === (detail.tabId ?? page.tabs[0].id),
				(tab) => `tab:${tab.id}`
			)
		);
	}
	children.push(pagedTiles(page, detailKey(detail)));
	return children;
}

function detailView(detail: Detail): UiNode {
	let body: UiNode[];
	if (detail.kind === 'show') body = showView(detail);
	else if (detail.kind === 'meta') body = metaView(detail);
	else {
		body = [{ type: 'text', value: detail.page?.title ?? detail.title, variant: 'display' }];
		body.push(detail.page ? curatedView(detail.page) : pending(detailKey(detail)));
	}
	return { type: 'container', direction: 'column', children: [backButton(), ...body] };
}

// --- screen ---------------------------------------------------------------

const SECTIONS: { id: Exclude<Section, 'search'>; icon: HostIcon; label: () => string }[] = [
	{ id: 'home', icon: 'home', label: () => t.home },
	{ id: 'live', icon: 'radio', label: () => t.live },
	{ id: 'categories', icon: 'grid', label: () => t.categories },
	{ id: 'az', icon: 'list', label: () => t.az },
	{ id: 'mine', icon: 'bookmark', label: () => t.mine }
];

function sidebar(): UiNode {
	const nav: UiNode[] = [
		{
			type: 'textInput',
			label: t.search,
			placeholder: t.searchPlaceholder,
			search: true,
			suggestions,
			onInput: 'typing',
			onSubmit: 'search'
		},
		...SECTIONS.map(
			(entry): UiNode => ({
				type: 'button',
				label: entry.label(),
				variant: 'nav',
				icon: entry.icon,
				selected: section === entry.id && stack.length === 0,
				onSelect: `nav:${entry.id}`
			})
		)
	];
	const accountEntries: UiNode[] = account.isSignedIn()
		? [
				{ type: 'text', value: account.accountName() ? t.signedInAs(account.accountName()!) : t.signedIn, variant: 'subtitle', lines: 2 },
				{ type: 'button', label: t.signOut, variant: 'nav', icon: 'log-out', onSelect: 'signOut' }
			]
		: [{ type: 'button', label: t.signIn, variant: 'nav', icon: 'log-in', onSelect: 'nav:mine' }];
	return {
		type: 'container',
		direction: 'column',
		width: SIDEBAR_WIDTH,
		sticky: true,
		justify: 'between',
		children: [
			{ type: 'container', direction: 'column', children: nav },
			{ type: 'container', direction: 'column', children: accountEntries }
		]
	};
}

let activated = false;

function publishScreen() {
	if (!activated) return;
	// Kept across publishes so an event still finds its tile; only trimmed
	// when it grows large.
	if (tiles.size > 5_000) tiles.clear();
	const top = stack.at(-1);
	app.publishScreen({
		screenId: SCREEN_ID,
		root: {
			type: 'container',
			direction: 'row',
			alignStart: true,
			children: [
				sidebar(),
				{ type: 'container', direction: 'column', grow: true, children: [top ? detailView(top) : sectionView()] }
			]
		}
	});
}

// --- dashboard --------------------------------------------------------------

function suggestionCard(tile: Tile): HomeCard | undefined {
	if (tile.kind === 'video' && !tile.live) {
		return {
			kind: 'suggestion',
			id: tile.id,
			title: tile.title,
			meta: tile.meta,
			image: tile.image ?? '',
			action: { type: 'session', sessionId: `v:${tile.canonical}`, context: tile.seriesCanonical }
		};
	}
	if (tile.kind === 'show' && tile.movie) {
		return {
			kind: 'suggestion',
			id: tile.id,
			title: tile.title,
			meta: tile.meta,
			image: tile.image ?? '',
			action: { type: 'session', sessionId: `v:${tile.movie.canonical}` }
		};
	}
	return undefined;
}

// Home cards: where the account left off, then what the front page features
// that plays straight away (videos and films; a show needs its page).
function publishDashboard() {
	if (!activated) return;
	const cards: HomeCard[] = [];
	const seen = new Set<string>();
	for (const { tile, progress } of continueTiles ?? []) {
		seen.add(tile.id);
		cards.push({
			kind: 'resume',
			id: tile.id,
			title: tile.title,
			subtitle: tile.meta,
			image: tile.image ?? '',
			progress,
			action: { type: 'session', sessionId: `v:${tile.canonical}`, context: tile.seriesCanonical }
		});
	}
	const featured = [...(home?.hero ?? []), ...(home?.rows ?? []).flatMap((row) => row.tiles)];
	for (const tile of featured) {
		if (cards.length >= DASHBOARD_CARDS) break;
		const card = suggestionCard(tile);
		if (!card || seen.has(card.id)) continue;
		seen.add(card.id);
		cards.push(card);
	}
	app.publishDashboard({ cards });
}

// --- loading ----------------------------------------------------------------

async function load(key: string, run: () => Promise<void>) {
	failed.delete(key);
	try {
		await run();
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${errorText(err)}`);
	}
	publishScreen();
}

function historyForRecommendations(): zdf.UsageHistory | undefined {
	if (!continueTiles?.length) return undefined;
	return {
		plays: continueTiles.map(({ tile, progress }) => ({
			id: tile.id,
			timestamp: new Date().toISOString(),
			currentPosition: Math.round(progress * (tile.durationSeconds ?? 0))
		}))
	};
}

async function loadRecommendations(page: CuratedPage) {
	const rows = page.rows.filter((row) => row.configuration && row.configuration !== CONTINUE_CONFIG);
	await Promise.all(
		rows.map(async (row) => {
			try {
				const filled = await zdf.recommendations(
					row.configuration!,
					row.maxClusters ?? 1,
					row.maxTeasers ?? 24,
					historyForRecommendations()
				);
				recommended.set(row.configuration!, filled);
			} catch (err) {
				// A recommendation row is a bonus, the page stands without it.
				log('warn', `recommendations ${row.configuration} failed: ${errorText(err)}`);
			}
		})
	);
}

function loadHome() {
	return load('home', async () => {
		const page = await zdf.curatedPage(zdf.FRONT_PAGE);
		home = page;
		publishDashboard();
		publishScreen();
		await loadRecommendations(page);
	});
}

function loadLive() {
	return load('live', async () => {
		const page = await zdf.livePage();
		live = page;
		publishScreen();
		const channels = page.channels.flatMap((channel) => (channel.tvService ? [channel.tvService] : []));
		nowOn = await zdf.epgNow(channels).catch((err: unknown) => {
			log('warn', `epg failed: ${errorText(err)}`);
			return nowOn;
		});
	});
}

function loadAz() {
	const tab = azTab;
	return load('az', async () => {
		const page = await zdf.catalog(tab);
		if (azTab !== tab) return;
		az = page;
	});
}

async function loadAccount() {
	if (!account.isSignedIn()) {
		bookmarkTiles = undefined;
		continueTiles = undefined;
		progressById.clear();
		return;
	}
	await load('mine', async () => {
		const [marks, progress] = await Promise.all([
			account.bookmarks(),
			account.history().catch((err: unknown) => {
				log('warn', `history failed: ${errorText(err)}`);
				return [];
			})
		]);
		progressById.clear();
		for (const entry of progress) {
			if (entry.duration) progressById.set(entry.videoId, Math.min(1, entry.position / entry.duration));
		}
		const open = account.unfinished(progress).slice(0, 24);
		const markedVideos = marks.filter((mark) => mark.type === 'VIDEO').map((mark) => mark.id);
		const markedShows = marks.filter((mark) => mark.type === 'SMART_COLLECTION').map((mark) => mark.id);
		const [videos, unfinishedVideos, shows] = await Promise.all([
			zdf.videosByIds(markedVideos),
			zdf.videosByIds(open.map((entry) => entry.videoId)),
			Promise.all(markedShows.map((id) => zdf.showById(id).catch(() => undefined)))
		]);
		const byId = new Map<string, Tile>();
		for (const tile of [...videos, ...shows]) if (tile) byId.set(tile.id, tile);
		bookmarkTiles = marks.flatMap((mark) => byId.get(mark.id) ?? []);
		const unfinishedById = new Map(unfinishedVideos.map((tile) => [tile.id, tile]));
		continueTiles = open.flatMap((entry) => {
			const tile = unfinishedById.get(entry.videoId);
			return tile ? [{ tile, progress: progressById.get(entry.videoId) ?? 0 }] : [];
		});
	});
	if (!account.isSignedIn()) {
		// The session was refused while loading: show the sign-in again.
		bookmarkTiles = undefined;
		continueTiles = undefined;
	}
	publishDashboard();
}

function loadSection(target: Section) {
	if (target === 'home' || target === 'categories') return loadHome();
	if (target === 'live') return loadLive();
	if (target === 'az') return loadAz();
	if (target === 'mine') return loadAccount();
	return Promise.resolve();
}

function loadDetail(detail: Detail) {
	const key = detailKey(detail);
	return load(key, async () => {
		if (detail.kind === 'show') {
			const page = await zdf.showPage(detail.canonical, detail.seasonIndex, detail.collectionType);
			detail.page = page;
			detail.seasonIndex = page.seasonIndex;
		} else if (detail.kind === 'meta') {
			detail.page = await zdf.metaPage(detail.id, detail.tabId);
		} else {
			const page = await zdf.curatedPage(detail.canonical);
			detail.page = page;
			publishScreen();
			await loadRecommendations(page);
		}
	});
}

async function loadSeason(detail: Extract<Detail, { kind: 'show' }>, index: number) {
	const key = `season:${detail.canonical}`;
	detail.seasonIndex = index;
	failed.delete(key);
	publishScreen();
	try {
		const page = await zdf.showPage(detail.canonical, index, detail.page?.show.collectionType);
		if (detail.seasonIndex === index) detail.page = page;
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${errorText(err)}`);
	}
	publishScreen();
}

function mergeTiles(have: Tile[], more: Tile[]): Tile[] {
	const seen = new Set(have.map((tile) => `${tile.kind}:${tile.id}`));
	return [...have, ...more.filter((tile) => !seen.has(`${tile.kind}:${tile.id}`))];
}

async function fetchMore(key: string) {
	if (key === 'az' && az?.next) {
		const tab = azTab;
		const more = await zdf.catalog(tab, az.next);
		if (azTab === tab && az) az = { ...az, tiles: mergeTiles(az.tiles, more.tiles), next: more.next };
		return;
	}
	if (key === 'search' && searchState?.page?.next) {
		const current = searchState;
		const more = await zdf.search(current.query, current.page!.next);
		if (searchState === current && current.page) {
			current.page = { ...current.page, tiles: mergeTiles(current.page.tiles, more.tiles), next: more.next };
		}
		return;
	}
	if (key === 'typing' && typing?.page?.next) {
		const current = typing;
		const more = await zdf.search(current.text, current.page!.next);
		if (typing === current && current.page) {
			current.page = { ...current.page, tiles: mergeTiles(current.page.tiles, more.tiles), next: more.next };
		}
		return;
	}
	const detail = stack.find((entry) => detailKey(entry) === key);
	if (detail?.kind === 'show' && detail.page?.next) {
		const page = detail.page;
		const more = await zdf.moreEpisodes(page);
		if (detail.page === page) detail.page = more;
	} else if (detail?.kind === 'meta' && detail.page?.next) {
		const page = detail.page;
		const more = await zdf.metaPage(detail.id, detail.tabId, page.next);
		if (detail.page === page) detail.page = { ...page, tiles: mergeTiles(page.tiles, more.tiles), next: more.next };
	}
}

async function loadMore(key: string) {
	if (loadingMore.has(key)) return;
	loadingMore.add(key);
	try {
		await fetchMore(key);
	} catch (err) {
		// The skeletons ask again a few seconds later, so a failure retries.
		log('error', `more ${key} failed: ${errorText(err)}`);
	} finally {
		loadingMore.delete(key);
	}
	publishScreen();
}

// --- search -----------------------------------------------------------------

const RECENT_FILE = 'recent-searches.json';
const RECENT_MAX = 8;

async function loadRecent() {
	if (!hasStorage()) return;
	const stored = await readJson<string[]>(storagePath(RECENT_FILE)).catch(() => undefined);
	if (Array.isArray(stored)) recent = stored.filter((entry) => typeof entry === 'string').slice(0, RECENT_MAX);
}

function rememberSearch(query: string) {
	recent = [query, ...recent.filter((entry) => entry.toLowerCase() !== query.toLowerCase())].slice(0, RECENT_MAX);
	if (hasStorage()) void writeJson(storagePath(RECENT_FILE), recent).catch(() => undefined);
}

let typingTimer: ReturnType<typeof setTimeout> | undefined;

function textOf(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function onTyping(value: unknown) {
	const text = textOf(value);
	clearTimeout(typingTimer);
	section = 'search';
	stack = [];
	const current: NonNullable<typeof typing> = { text };
	typing = current;
	failed.delete('typing');
	publishScreen();
	if (text.length < 2) {
		suggestions = [];
		return;
	}
	// Results follow the typing after a short pause, so each keystroke
	// doesn't start its own search.
	typingTimer = setTimeout(async () => {
		try {
			const page = await zdf.search(text);
			if (typing !== current) return;
			current.page = page;
			suggestions = page.suggestions.slice(0, 6);
		} catch (err) {
			if (typing !== current) return;
			failed.add('typing');
			log('error', `search "${text}" failed: ${errorText(err)}`);
		}
		publishScreen();
	}, SEARCH_DELAY_MS);
}

async function runSearch(query: string) {
	clearTimeout(typingTimer);
	// What was already found for the same text is shown right away.
	const known = typing?.text === query ? typing.page : undefined;
	typing = undefined;
	suggestions = [];
	section = 'search';
	stack = [];
	rememberSearch(query);
	const current: NonNullable<typeof searchState> = { query, page: known };
	searchState = current;
	failed.delete('search');
	publishScreen();
	if (known) return;
	try {
		current.page = await zdf.search(query);
	} catch (err) {
		if (searchState === current) failed.add('search');
		log('error', `search "${query}" failed: ${errorText(err)}`);
	}
	if (searchState === current) publishScreen();
}

// --- account ----------------------------------------------------------------

async function onSignIn() {
	const email = signInForm.email.trim();
	const password = signInForm.password;
	if (!email || !password || signInForm.busy) return;
	signInForm = { ...signInForm, busy: true, error: '' };
	publishScreen();
	try {
		await account.signIn(email, password);
		signInForm = { email: '', password: '', busy: false, error: '' };
	} catch (err) {
		log('warn', `sign-in failed: ${errorText(err)}`);
		const message = err instanceof account.SignInError ? t.wrongCredentials : t.signInFailed;
		signInForm = { ...signInForm, password: '', busy: false, error: message };
	}
	publishScreen();
	if (account.isSignedIn()) {
		await loadAccount();
		// The recommendations follow the account's history from now on.
		if (home) await loadRecommendations(home);
		publishScreen();
	}
}

async function onSignOut() {
	await account.signOut();
	bookmarkTiles = undefined;
	continueTiles = undefined;
	progressById.clear();
	recommended.clear();
	publishScreen();
	publishDashboard();
	if (home) {
		await loadRecommendations(home);
		publishScreen();
	}
}

// --- events -----------------------------------------------------------------

function openSection(target: Section) {
	section = target;
	stack = [];
	typing = undefined;
	clearTimeout(typingTimer);
	publishScreen();
	void loadSection(target);
}

function push(detail: Detail) {
	typing = undefined;
	clearTimeout(typingTimer);
	stack.push(detail);
	publishScreen();
	void loadDetail(detail);
}

function onShow(canonical: string) {
	const tile = tiles.get(`show:${canonical}`);
	push({
		kind: 'show',
		canonical,
		title: tile?.title ?? 'ZDF',
		collectionType: tile?.kind === 'show' ? tile.collectionType : undefined
	});
}

function onMeta(id: string) {
	push({ kind: 'meta', id, title: tiles.get(`meta:${id}`)?.title ?? t.categories });
}

function onCurated(canonical: string) {
	push({ kind: 'curated', canonical, title: tiles.get(`curated:${canonical}`)?.title ?? 'ZDF' });
}

function onBack() {
	stack.pop();
	publishScreen();
}

function onRetry(key: string) {
	if (key === 'home') return void loadHome();
	if (key === 'live') return void loadLive();
	if (key === 'az') return void loadAz();
	if (key === 'mine') return void loadAccount();
	if (key === 'search' && searchState) return void runSearch(searchState.query);
	if (key === 'typing' && typing) return onTyping(typing.text);
	const top = stack.at(-1);
	if (!top) return;
	if (key === `season:${top.kind === 'show' ? top.canonical : ''}` && top.kind === 'show') {
		return void loadSeason(top, top.seasonIndex ?? 0);
	}
	if (key === detailKey(top)) void loadDetail(top);
}

function onSeason(index: string) {
	const top = stack.at(-1);
	if (top?.kind !== 'show') return;
	void loadSeason(top, Number(index));
}

function onMetaTab(tabId: string) {
	const top = stack.at(-1);
	if (top?.kind !== 'meta') return;
	top.tabId = tabId;
	top.page = undefined;
	publishScreen();
	void loadDetail(top);
}

function onAzTab(index: string) {
	azTab = Number(index);
	az = az ? { ...az, tiles: [], next: undefined } : undefined;
	void loadAz();
	publishScreen();
}

const EXACT_EVENTS = new Map<string, (value: unknown) => void>([
	['typing', onTyping],
	['search', (value) => {
		const query = textOf(value);
		if (query) void runSearch(query);
	}],
	['back', onBack],
	['signIn', (value) => {
		if (typeof value === 'string' && value) signInForm.password = value;
		void onSignIn();
	}],
	['signOut', () => void onSignOut()],
	['form:email', (value) => {
		signInForm.email = typeof value === 'string' ? value : '';
	}],
	['form:password', (value) => {
		signInForm.password = typeof value === 'string' ? value : '';
	}]
]);

const PATTERN_EVENTS: [RegExp, (match: string) => void][] = [
	[/^nav:(home|live|categories|az|mine)$/, (target) => openSection(target as Section)],
	[/^show:(.+)$/, onShow],
	[/^meta:(.+)$/, onMeta],
	[/^curated:(.+)$/, onCurated],
	[/^season:(\d+)$/, onSeason],
	[/^tab:(.+)$/, onMetaTab],
	[/^az:(\d+)$/, onAzTab],
	[/^recent:(\d+)$/, (index) => {
		const query = recent[Number(index)];
		if (query) void runSearch(query);
	}],
	[/^more:(.+)$/, (key) => void loadMore(key)],
	[/^retry:(.+)$/, onRetry]
];

function routeUiEvent(eventId: string, value: unknown) {
	const exact = EXACT_EVENTS.get(eventId);
	if (exact) return exact(value);
	for (const [pattern, handler] of PATTERN_EVENTS) {
		const match = pattern.exec(eventId);
		if (match) return handler(match[1]);
	}
}

// --- playback ---------------------------------------------------------------

function canonicalOf(sessionId: string): string {
	return sessionId.startsWith('v:') ? sessionId.slice(2) : sessionId;
}

async function resolve(sessionId: string) {
	const canonical = canonicalOf(sessionId);
	const { tile, ptmd } = await zdf.videoByCanonical(canonical);
	if (tile?.startsAt) {
		throw new Error(`This livestream starts ${startFormat.format(new Date(tile.startsAt))}.`);
	}
	if (!tile || !ptmd) throw new Error('This video is no longer available.');
	if (tile.fskBlocked) throw new Error('Because of its age rating this video is only available after 10 pm.');
	const stream = await resolvePtmd(ptmd, { title: tile.title, durationSeconds: tile.durationSeconds, live: tile.live });
	if (tile.live) return stream;
	videoIds.set(sessionId, tile.id);
	const startPosition = await startPositionFor(sessionId, tile.id, tile.durationSeconds ?? 0);
	return startPosition === undefined ? stream : { ...stream, startPosition };
}

// --- watch progress -------------------------------------------------------------

// Signed in, the account's playback history keeps where each video stopped,
// shared with zdf.de and ZDF's apps; `played` covers this run until the
// history has the write. Signed out, positions stay in /storage.
const played = new ProgressStore();
const stored = new ProgressStore('progress.json');
// The video id the account's history knows a session's video by.
const videoIds = new Map<string, string>();
// The history gets a playing position about once a minute, not every report.
const ACCOUNT_WRITE_INTERVAL_MS = 60_000;
const lastAccountWrite = new Map<string, number>();

async function startPositionFor(sessionId: string, videoId: string, durationSeconds: number): Promise<number | undefined> {
	const local = (await played.get(sessionId)) ?? (account.isSignedIn() ? undefined : await stored.get(sessionId));
	if (local) return local.watched ? undefined : resumePosition(local.position, local.duration || durationSeconds);
	if (!account.isSignedIn()) return undefined;
	const history = await withTimeout(account.history(), 8_000).catch(() => [] as account.Progress[]);
	const entry = history.find((item) => item.videoId === videoId);
	return entry ? resumePosition(entry.position, entry.duration || durationSeconds) : undefined;
}

async function onPlaybackProgress(report: PlaybackProgress) {
	await played.record(report);
	if (!account.isSignedIn()) {
		await stored.record(report);
		return;
	}
	const videoId = videoIds.get(report.sessionId);
	if (!videoId) return;
	const now = Date.now();
	if (report.state === 'playing' && now - (lastAccountWrite.get(videoId) ?? 0) < ACCOUNT_WRITE_INTERVAL_MS) return;
	lastAccountWrite.set(videoId, now);
	const finished = report.state === 'ended' || isWatched(report.position, report.duration);
	try {
		await account.savePosition(videoId, finished ? report.duration : report.position, report.duration);
	} catch (err) {
		log('warn', `saving the position of ${videoId} failed: ${errorText(err)}`);
		return;
	}
	if (report.state === 'stopped' || report.state === 'ended') void loadAccount();
}

// Shows read in order: the next episode of the season, then the first one of
// the next season. Shows that list their newest first (daily shows, news)
// have no "next" to play.
async function nextEpisode(current: string, show: string): Promise<string | undefined> {
	let page = await zdf.showPage(show);
	if (zdf.newestFirst(page.show.collectionType)) return undefined;
	for (let guard = 0; guard < 20; guard++) {
		const index = page.episodes.findIndex((episode) => episode.canonical === current);
		if (index >= 0 && index + 1 < page.episodes.length) return page.episodes[index + 1].canonical;
		if (index >= 0 && page.next) {
			page = await zdf.moreEpisodes(page);
			continue;
		}
		if (index < 0 && page.next) {
			page = await zdf.moreEpisodes(page);
			continue;
		}
		if (index < 0) {
			// Not in the default season: look through the others.
			const other = page.seasons.findIndex((_, i) => i !== page.seasonIndex && !visited.has(i));
			if (other < 0) return undefined;
			visited.add(other);
			page = await zdf.showPage(show, other, page.show.collectionType);
			continue;
		}
		// The last episode of its season: the season numbered one higher.
		const number = page.seasons[page.seasonIndex]?.number;
		const nextSeason = page.seasons.findIndex((season) => season.number === (number ?? 0) + 1);
		if (nextSeason < 0) return undefined;
		const following = await zdf.showPage(show, nextSeason, page.show.collectionType);
		return following.episodes[0]?.canonical;
	}
	return undefined;
}
const visited = new Set<number>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())
	]);
}

// --- protocol ---------------------------------------------------------------

let retryTimer: ReturnType<typeof setTimeout> | undefined;

// ZDF may be unreachable while the TV is still joining the network, so a
// front page that failed to load is tried again until it is there.
function retryHome() {
	clearTimeout(retryTimer);
	if (home) return;
	retryTimer = setTimeout(() => void loadHome().then(retryHome), 30_000);
	retryTimer.unref?.();
}

async function activate() {
	await Promise.all([account.loadSession(), loadRecent()]);
	activated = true;
	publishScreen();
	await Promise.all([loadHome(), loadAccount()]);
	retryHome();
}

const app = defineApp((context) => ({
	onActivate() {
		t = messagesFor(context.locale);
		return activate();
	},

	onLocale() {
		t = messagesFor(context.locale);
		publishScreen();
		publishDashboard();
	},

	// The front page changes during the day, and so does the account's
	// progress: both are reloaded when the home screen asks.
	onRefreshDashboard() {
		if (!activated) return;
		void Promise.all([loadHome(), loadAccount()]).then(publishDashboard);
	},

	onUiEvent(event) {
		if (event.screenId === SCREEN_ID) routeUiEvent(event.eventId, event.value);
	},

	resolveStream: ({ sessionId }) => resolve(sessionId),

	onPlaybackProgress,

	resolveNext: async ({ sessionId, context: show }) => {
		if (!show) return {};
		visited.clear();
		try {
			const next = await withTimeout(nextEpisode(canonicalOf(sessionId), show), 10_000);
			return next ? { sessionId: `v:${next}` } : {};
		} catch (err) {
			log('warn', `next episode failed: ${errorText(err)}`);
			return {};
		}
	}
}));
