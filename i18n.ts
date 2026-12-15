// The app's own words, in German (ZDF's language) and English. Everything ZDF
// sends (titles, descriptions, row names) stays in German either way.
import { pickLocale } from '@pivi/sdk/locale';

const de = {
	home: 'Startseite',
	live: 'Live-TV',
	categories: 'Kategorien',
	az: 'Sendungen A-Z',
	mine: 'Mein ZDF',
	search: 'Suche',
	searchPlaceholder: 'Sendungen, Filme, Themen',
	typeToSearch: 'Gib etwas ein, um zu suchen.',
	recentSearches: 'Letzte Suchen',
	resultsFor: (query: string) => `Ergebnisse für „${query}“`,
	noResults: (query: string) => `Keine Ergebnisse für „${query}“.`,
	loadFailed: 'Das konnte gerade nicht geladen werden.',
	tryAgain: 'Erneut versuchen',
	empty: 'Hier gibt es gerade nichts.',
	back: 'Zurück',
	highlights: 'Highlights',
	nowOn: 'Jetzt',
	channels: 'Sender',
	minutes: (n: number) => `${n} Min.`,
	liveBadge: 'Live',
	soonBadge: 'Bald',
	startsAt: (when: string) => `Live ab ${when}`,
	episode: (season: number | undefined, episode: number) =>
		season ? `Staffel ${season}, Folge ${episode}` : `Folge ${episode}`,
	episodes: 'Folgen',
	fsk: 'Ab 22 Uhr verfügbar',
	continueWatching: 'Weiterschauen',
	bookmarks: 'Merkliste',
	noBookmarks: 'Deine Merkliste ist leer. Merke dir Sendungen auf zdf.de oder in der ZDF-App.',
	signIn: 'Anmelden',
	signOut: 'Abmelden',
	signedInAs: (name: string) => `Angemeldet als ${name}`,
	signedIn: 'Angemeldet',
	signInTitle: 'Mit deinem ZDF-Konto anmelden',
	signInHint:
		'Optional: Angemeldet siehst du deine Merkliste, kannst weiterschauen und bekommst Empfehlungen. Es gilt dein ARD-ZDF-Login.',
	email: 'E-Mail',
	password: 'Passwort',
	signingIn: 'Anmeldung läuft…',
	signInFailed: 'Anmeldung fehlgeschlagen. Bitte später erneut versuchen.',
	wrongCredentials: 'E-Mail oder Passwort ist falsch.',
	register: 'Noch kein Konto? Auf dem Handy registrieren',
	noStorage: 'Die Anmeldung bleibt nur bis zum Neustart, weil die App keinen Speicher hat.'
};

export type Messages = typeof de;

const en: Messages = {
	home: 'Home',
	live: 'Live TV',
	categories: 'Categories',
	az: 'Shows A-Z',
	mine: 'My ZDF',
	search: 'Search',
	searchPlaceholder: 'Shows, films, topics',
	typeToSearch: 'Type something to search.',
	recentSearches: 'Recent searches',
	resultsFor: (query) => `Results for "${query}"`,
	noResults: (query) => `No results for "${query}".`,
	loadFailed: "Couldn't load this right now.",
	tryAgain: 'Try again',
	empty: 'Nothing here right now.',
	back: 'Back',
	highlights: 'Highlights',
	nowOn: 'Now',
	channels: 'Channels',
	minutes: (n) => `${n} min`,
	liveBadge: 'Live',
	soonBadge: 'Soon',
	startsAt: (when) => `Live from ${when}`,
	episode: (season, episode) => (season ? `Season ${season}, episode ${episode}` : `Episode ${episode}`),
	episodes: 'Episodes',
	fsk: 'Available after 10 pm',
	continueWatching: 'Continue watching',
	bookmarks: 'Watchlist',
	noBookmarks: 'Your watchlist is empty. Bookmark shows on zdf.de or in the ZDF app.',
	signIn: 'Sign in',
	signOut: 'Sign out',
	signedInAs: (name) => `Signed in as ${name}`,
	signedIn: 'Signed in',
	signInTitle: 'Sign in with your ZDF account',
	signInHint:
		'Optional: signed in, you see your watchlist, continue where you left off and get recommendations. Your ARD-ZDF login works.',
	email: 'E-mail',
	password: 'Password',
	signingIn: 'Signing in…',
	signInFailed: 'Sign-in failed. Please try again later.',
	wrongCredentials: 'E-mail or password is wrong.',
	register: 'No account yet? Register on your phone',
	noStorage: 'Without storage the sign-in only lasts until the app restarts.'
};

const MESSAGES = { de, en };

export function messagesFor(locale: string): Messages {
	return MESSAGES[pickLocale(locale, ['de', 'en'], 'de')];
}
