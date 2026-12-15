// The optional "Mein ZDF" account (the shared ARD-ZDF login). ZDF's own TV
// apps sign in with e-mail and password, so this does too, through the same
// identity service www.zdf.de uses: the password goes to ZDF once and only the
// session token is kept, in the app's storage. Signed in, the app reads the
// account's Merkliste (bookmarked videos and shows) and its viewing history,
// which feeds "continue watching" and ZDF's personal recommendations.
import { hasStorage, readJson, removeFile, storagePath, writeJson } from '@pivi/sdk/storage';
import { API_BASE, ApiError, IDENTITY_ACCEPT, apiJson } from './client';

const IDENTITY = `${API_BASE}/identity`;
const USAGE = `${API_BASE}/usage-data`;
const SESSION_FILE = 'session.json';

type Session = { token: string; userId?: string; name?: string };

let session: Session | undefined;

function sessionFile(): string | undefined {
	return hasStorage() ? storagePath(SESSION_FILE) : undefined;
}

export async function loadSession(): Promise<void> {
	const file = sessionFile();
	if (!file) return;
	const stored = await readJson<Session>(file).catch(() => undefined);
	if (stored && typeof stored.token === 'string') session = stored;
}

async function saveSession() {
	const file = sessionFile();
	if (!file) return;
	if (session) await writeJson(file, session);
	else await removeFile(file).catch(() => undefined);
}

export function isSignedIn(): boolean {
	return session !== undefined;
}

export function accountName(): string | undefined {
	return session?.name;
}

function identityHeaders(token?: string): Record<string, string> {
	return { accept: IDENTITY_ACCEPT, ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

// A request as the signed-in user. A refused token means the session ended
// (signed out elsewhere, expired): it is dropped so the app shows the sign-in
// again instead of failing on every screen.
async function asUser<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
	if (!session) throw new Error('not signed in');
	try {
		return await apiJson<T>(url, {
			...(init.method ? { method: init.method } : {}),
			headers: {
				...identityHeaders(session.token),
				...(init.body !== undefined ? { 'content-type': 'application/json' } : {})
			},
			...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
		});
	} catch (err) {
		if (err instanceof ApiError && err.status === 401) {
			session = undefined;
			await saveSession();
		}
		throw err;
	}
}

export class SignInError extends Error {}

type UserInfo = { id?: string; uid?: string; firstName?: string; firstname?: string; email?: string };

function nameOf(info: UserInfo): string | undefined {
	return info.firstName || info.firstname || info.email || undefined;
}

export async function signIn(email: string, password: string): Promise<void> {
	let answer: { token?: string };
	try {
		answer = await apiJson<{ token?: string }>(`${IDENTITY}/login`, {
			method: 'POST',
			headers: { ...identityHeaders(), 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ grant_type: 'password', username: email, password }).toString()
		});
	} catch (err) {
		if (err instanceof ApiError && (err.status === 400 || err.status === 401)) {
			throw new SignInError('E-mail or password is wrong.');
		}
		throw err;
	}
	if (!answer?.token) throw new SignInError('ZDF did not accept the sign-in.');
	session = { token: answer.token };
	try {
		const info = await asUser<UserInfo>(`${IDENTITY}/userinfo`);
		session = { token: answer.token, userId: info.id ?? info.uid, name: nameOf(info) };
	} catch {
		// The account works without its name; the history needs the id and is
		// looked up again later.
	}
	await saveSession();
}

export async function signOut(): Promise<void> {
	const token = session?.token;
	session = undefined;
	await saveSession();
	if (!token) return;
	await apiJson(`${IDENTITY}/logout`, { method: 'POST', headers: identityHeaders(token) }).catch(() => undefined);
}

async function userId(): Promise<string | undefined> {
	if (session?.userId) return session.userId;
	const info = await asUser<UserInfo>(`${IDENTITY}/userinfo`);
	if (session) {
		session = { ...session, userId: info.id ?? info.uid, name: session.name ?? nameOf(info) };
		await saveSession();
	}
	return session?.userId;
}

export type Bookmark = { id: string; type: string; date: number };

type RawFavourite = { id?: string; type?: string; eventDate?: number | string; externalId?: string; eventType?: string };

// The Merkliste, newest first. Older accounts store entries in a previous
// shape (eventType/externalId), which the website still reads too.
export function bookmarksOf(favourites: RawFavourite[] | undefined): Bookmark[] {
	const result: Bookmark[] = [];
	for (const entry of favourites ?? []) {
		const id = entry.id ?? entry.externalId;
		const type = entry.type ?? (entry.eventType === 'bookmark' ? 'VIDEO' : entry.eventType ? 'SMART_COLLECTION' : undefined);
		if (!id || !type) continue;
		const date = typeof entry.eventDate === 'string' ? Date.parse(entry.eventDate) / 1000 : (entry.eventDate ?? 0);
		result.push({ id, type, date: date > 1e11 ? date / 1000 : date });
	}
	return result.sort((a, b) => b.date - a.date);
}

export async function bookmarks(): Promise<Bookmark[]> {
	const details = await asUser<{ favourites?: RawFavourite[] }>(`${IDENTITY}/userdetails`);
	return bookmarksOf(details.favourites);
}

export type Progress = { videoId: string; position: number; duration: number; date: number };

type RawEntry = { externalId?: string; currentPosition?: number; duration?: number; eventDate?: number | string };

// The account's playback positions, newest first, keyed by video id the way
// the GraphQL API knows videos. Finished videos (within the last 5%) and ones
// barely started are left out of "continue watching".
export function progressOf(entries: RawEntry[] | undefined): Progress[] {
	const seen = new Set<string>();
	const result: Progress[] = [];
	for (const entry of entries ?? []) {
		// The history keys a video as `<id>` or `<id>_<suffix>` for variants.
		const videoId = entry.externalId?.split('_')[0];
		if (!videoId || seen.has(videoId)) continue;
		seen.add(videoId);
		const date = typeof entry.eventDate === 'string' ? Date.parse(entry.eventDate) : (entry.eventDate ?? 0);
		result.push({ videoId, position: entry.currentPosition ?? 0, duration: entry.duration ?? 0, date });
	}
	return result.sort((a, b) => b.date - a.date);
}

export function unfinished(progress: Progress[]): Progress[] {
	return progress.filter((entry) => {
		if (!entry.duration) return entry.position > 30;
		const share = entry.position / entry.duration;
		return entry.position > 30 && share < 0.95;
	});
}

export async function history(): Promise<Progress[]> {
	const id = await userId();
	if (!id) return [];
	const answer = await asUser<{ seamlessViewEntries?: RawEntry[] }>(
		`${USAGE}/user-histories/${encodeURIComponent(id)}/seamless-view-entries?profile=web&limit=100&includeNestedObjects=false`
	);
	return progressOf(answer.seamlessViewEntries);
}

/**
 * Where a video was left, written to the account's playback history the way
 * zdf.de's player does (PATCH playbackHistory/entries, positions in seconds),
 * so "Weiterschauen" on every device has it.
 */
export async function savePosition(videoId: string, position: number, duration: number): Promise<void> {
	const id = await userId();
	if (!id) return;
	await asUser(`${USAGE}/user-histories/${encodeURIComponent(id)}/playbackHistory/entries`, {
		method: 'PATCH',
		body: {
			entries: [
				{
					externalId: videoId,
					duration: Math.round(duration),
					eventDate: new Date().toISOString(),
					currentPosition: Math.max(0, Math.round(position))
				}
			]
		}
	});
}
