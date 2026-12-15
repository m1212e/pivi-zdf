// The transport to ZDF's own web APIs, the ones www.zdf.de itself talks to:
// the GraphQL content API, the stream manifests (ptmd), the account service
// (identity) and the viewing history (usage-data). All of them want the
// anonymous `api-auth` token the website ships in its page, which is read from
// www.zdf.de once and read again when ZDF stops accepting it.
export class ApiError extends Error {
	constructor(
		message: string,
		readonly status?: number
	) {
		super(message);
	}
}

const PAGE_URL = 'https://www.zdf.de/';
export const API_BASE = 'https://api.zdf.de';
const GRAPHQL_URL = `${API_BASE}/graphql`;
const CONFIG_URL = 'https://ngp.zdf.de/configs/zdf/zdfmt25/configuration.json';
const USER_AGENT =
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const TIMEOUT_MS = 15_000;
// The identity service answers in this media type, as on the website.
export const IDENTITY_ACCEPT = 'application/vnd.de.zdf.v1.0+json';

// The page escapes its embedded JSON the Next.js way, a backslash before every
// quote, so both spellings are accepted.
const TOKEN_RE = /apiAuthToken\\?":\\?"([A-Za-z0-9_-]+)/;
const APP_ID_RE = /personalization\\?":\{[^}]*?appId\\?":\\?"([A-Za-z0-9_.-]+)/;

type SiteConfig = { token: string; appId: string };

let site: Promise<SiteConfig> | undefined;

export function tokenOfPage(page: string): SiteConfig {
	const token = TOKEN_RE.exec(page)?.[1];
	if (!token) throw new ApiError('zdf.de carries no API token');
	return { token, appId: APP_ID_RE.exec(page)?.[1] ?? 'zdf-web' };
}

async function loadSite(): Promise<SiteConfig> {
	const response = await fetch(PAGE_URL, {
		headers: { 'user-agent': USER_AGENT },
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	if (!response.ok) throw new ApiError(`zdf.de answered ${response.status}`, response.status);
	return tokenOfPage(await response.text());
}

// One shared load, so a screen full of parallel requests reads the page once.
// A failed load is forgotten, the next request tries again.
export function siteConfig(): Promise<SiteConfig> {
	site ??= loadSite().catch((err: unknown) => {
		site = undefined;
		throw err;
	});
	return site;
}

function forgetToken(used: SiteConfig) {
	void site?.then((current) => {
		if (current === used) site = undefined;
	});
}

// 401 and 403 are what ZDF answers once a token has been rotated.
function isTokenRefusal(status: number): boolean {
	return status === 401 || status === 403;
}

type JsonInit = { method?: string; headers?: Record<string, string>; body?: string };

// A JSON request with the site token, retried once with a fresh token when it
// was refused. `authorized` requests (a signed-in user's) are refused for their
// own token too, so those are not retried.
export async function apiJson<T>(url: string, init: JsonInit = {}): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		const config = await siteConfig();
		const response = await fetch(url, {
			method: init.method ?? 'GET',
			body: init.body,
			headers: {
				'api-auth': `Bearer ${config.token}`,
				'zdf-app-id': config.appId,
				'user-agent': USER_AGENT,
				...init.headers
			},
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		if (isTokenRefusal(response.status) && attempt === 0 && !init.headers?.authorization) {
			forgetToken(config);
			continue;
		}
		if (!response.ok) {
			throw new ApiError(`${new URL(url).pathname} answered ${response.status}`, response.status);
		}
		if (response.status === 204) return undefined as T;
		return (await response.json()) as T;
	}
}

type GraphQLAnswer<T> = { data?: T; errors?: { message: string }[] };

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
	const answer = await apiJson<GraphQLAnswer<T>>(GRAPHQL_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'apollo-require-preflight': 'true' },
		body: JSON.stringify({ query, variables })
	});
	if (!answer.data) {
		throw new ApiError(answer.errors?.map((error) => error.message).join('; ') || 'empty answer');
	}
	return answer.data;
}

let playerId: Promise<string> | undefined;

// The player id that fills a ptmd template's {playerId}, from the website
// player's own configuration.
export function ptmdPlayerId(): Promise<string> {
	playerId ??= apiJson<{ ptmdPlayerId?: string }>(CONFIG_URL)
		.then((config) => {
			if (!config.ptmdPlayerId) throw new ApiError('no player id in the configuration');
			return config.ptmdPlayerId;
		})
		.catch((err: unknown) => {
			playerId = undefined;
			throw err;
		});
	return playerId;
}
