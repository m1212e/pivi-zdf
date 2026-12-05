// Entry point of the ZDF Mediathek app: speaks the host protocol over
// stdin/stdout (see @pivi/sdk/protocol.ts). The videos the mediathek's front
// page lists (api.ts) form the browse section, search types into the same
// list, and a card starts playback through the shared player. The sessionId
// is the video's id, which `resolveStream` maps to its stream manifest.
import type { HomeCard } from '@pivi/sdk/dashboard';
import type { UiNode } from '@pivi/sdk/ui';
import { defineApp } from '@pivi/sdk/app';
import { homeVideos, streams, type Video } from './api';

const SCREEN_ID = 'browse';
const SIDEBAR_WIDTH = '14rem';
const DASHBOARD_CARDS = 15;
const EMPTY_ERROR = "Couldn't load this right now.";

function log(level: 'warn' | 'error', message: string) {
	console.error(`[${level}] ${message}`);
}

// --- state ---------------------------------------------------------------

let home: Video[] | undefined;
let searchState: { query: string; results?: Video[] } | undefined;
// Keys that last failed to load.
const failed = new Set<string>();

// --- rendering -----------------------------------------------------------

function durationLabel(seconds: number | undefined): string | undefined {
	if (!seconds) return undefined;
	return `${Math.round(seconds / 60)} min`;
}

function videoCard(video: Video): UiNode {
	const badge = video.live ? 'Live' : durationLabel(video.durationSeconds);
	return {
		type: 'mediaCard',
		title: video.title,
		meta: 'ZDF',
		image: '',
		badge,
		action: { type: 'session', sessionId: video.id }
	};
}

function grid(cards: UiNode[], title?: string): UiNode {
	return { type: 'container', direction: 'row', wrap: true, title, children: cards };
}

function statusMessage(text: string, retry?: string): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		children: [
			{ type: 'text', value: text, variant: 'headline' },
			...(retry
				? [{ type: 'button', label: 'Try again', size: 'lg', onSelect: retry } as UiNode]
				: [])
		]
	};
}

function pending(key: string, retry: string): UiNode {
	return failed.has(key) ? statusMessage(EMPTY_ERROR, retry) : { type: 'spinner' };
}

function browseView(): UiNode {
	if (!home) return pending('home', 'nav:home');
	if (home.length === 0) return statusMessage('Nothing to browse right now.');
	return grid(home.map(videoCard), 'ZDF Mediathek');
}

function searchView(): UiNode {
	if (!searchState) return statusMessage('Type something to search.');
	const { query, results } = searchState;
	if (!results) return pending('search', 'retrySearch');
	if (results.length === 0) return statusMessage(`No results for "${query}".`);
	return grid(results.map(videoCard), `Results for "${query}"`);
}

function mainView(): UiNode {
	return searchState ? searchView() : browseView();
}

function sidebar(): UiNode {
	return {
		type: 'container',
		direction: 'column',
		width: SIDEBAR_WIDTH,
		sticky: true,
		children: [
			{
				type: 'textInput',
				label: 'Search',
				placeholder: 'Search the mediathek',
				search: true,
				onInput: 'typing',
				onSubmit: 'search'
			},
			{
				type: 'button',
				label: 'Home',
				variant: 'nav',
				icon: 'home',
				selected: !searchState,
				onSelect: 'nav:home'
			}
		]
	};
}

function publishScreen() {
	app.publishScreen({
		screenId: SCREEN_ID,
		root: {
			type: 'container',
			direction: 'row',
			alignStart: true,
			children: [sidebar(), { type: 'container', direction: 'column', grow: true, children: [mainView()] }]
		}
	});
}

function videoToCard(video: Video): HomeCard {
	return {
		kind: 'suggestion',
		id: video.id,
		title: video.title,
		meta: 'ZDF',
		image: '',
		action: { type: 'session', sessionId: video.id }
	};
}

function publishDashboard() {
	app.publishDashboard({ cards: (home ?? []).slice(0, DASHBOARD_CARDS).map(videoToCard) });
}

// --- loading -------------------------------------------------------------

async function load(key: string, run: () => Promise<void>) {
	failed.delete(key);
	try {
		await run();
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	publishScreen();
}

function loadHome() {
	return load('home', async () => {
		home = await homeVideos();
		publishDashboard();
	});
}

async function loadDashboard() {
	if (!home) await loadHome();
	else publishDashboard();
}

// --- events --------------------------------------------------------------

let typingTimer: ReturnType<typeof setTimeout> | undefined;

function textOf(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

// The front page is this app's whole catalog (see AGENTS.md), so search looks
// for the query in the loaded titles.
function searchVideos(query: string, list: Video[]): Video[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return list.filter((video) => {
		const title = video.title.toLowerCase();
		return words.every((word) => title.includes(word));
	});
}

async function runSearch(query: string) {
	const current: NonNullable<typeof searchState> = { query };
	searchState = current;
	failed.delete('search');
	publishScreen();
	try {
		const list = home ?? (await homeVideos());
		current.results = searchVideos(query, list);
	} catch (err) {
		if (searchState === current) failed.add('search');
		log('error', `search "${query}" failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (searchState === current) publishScreen();
}

function onTyping(value: unknown) {
	const text = textOf(value);
	clearTimeout(typingTimer);
	// Results follow the typing after a short pause, so each keystroke
	// doesn't start its own search.
	if (text.length >= 2) typingTimer = setTimeout(() => void runSearch(text), 400);
}

function onSearch(value: unknown) {
	clearTimeout(typingTimer);
	const text = textOf(value);
	if (text) void runSearch(text);
}

function onNav() {
	searchState = undefined;
	publishScreen();
	void loadHome();
}

function routeUiEvent(eventId: string, value: unknown) {
	if (eventId === 'typing') return onTyping(value);
	if (eventId === 'search') return onSearch(value);
	if (eventId === 'retrySearch') return searchState && void runSearch(searchState.query);
	if (eventId === 'nav:home') return onNav();
}

// --- protocol ------------------------------------------------------------

let activated = false;

const app = defineApp(() => ({
	onActivate() {
		activated = true;
		return loadHome();
	},

	// Everything on screen is German content with German titles; the next
	// publish would pick a locale up anyway, so this just repaints.
	onLocale() {
		if (activated) publishScreen();
	},

	// The front page goes stale within a day, reload it on refresh.
	onRefreshDashboard() {
		if (activated) void loadDashboard();
	},

	onUiEvent(event) {
		if (event.screenId === SCREEN_ID) routeUiEvent(event.eventId, event.value);
	},

	// The sessionId is the video id the card was built from. The manifest
	// (ptmd) is asked for live: its HLS master plays through pivi's player,
	// its mp4 as a single file when no HLS is listed.
	resolveStream: async ({ sessionId }) => {
		const video = (home ?? []).find((entry) => entry.id === sessionId);
		if (!video) throw new Error('This video is no longer listed.');
		const stream = await streams(video);
		if (stream.hlsUrl) {
			return {
				videoUrl: stream.hlsUrl,
				vcodec: 'h264',
				videoContainer: 'hls',
				title: video.title,
				duration: video.durationSeconds ?? 0
			};
		}
		if (stream.mp4Url) {
			return {
				videoUrl: stream.mp4Url,
				vcodec: 'h264',
				videoContainer: 'mp4',
				title: video.title,
				duration: video.durationSeconds ?? 0
			};
		}
		throw new Error('This video has no stream for the TV.');
	}
}));
