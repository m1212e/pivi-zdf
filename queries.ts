// The GraphQL documents this app sends to api.zdf.de/graphql. They are trimmed
// versions of the queries www.zdf.de's own client sends (getSearchResults,
// seasonByCanonical, specialPageByCanonical, getMetaCollectionContent,
// GetClusterList, getEpg...), asking only for the fields a TV card needs. The
// schema is not published, so every field here is one the website itself asks for.

const IMAGE = `imageWithoutLogo { layouts { dim768X432 original } }`;

const VIDEO = `
fragment VideoTile on Video {
	id
	title
	canonical
	editorialDate
	currentMediaType
	episodeInfo { seasonNumber episodeNumber }
	smartCollection { id title canonical }
	contentOwner { title }
	teaser { description ${IMAGE} }
	availability { fskBlocked }
	scheduledMedia { videoType editorialStart availableFrom }
	currentMedia {
		nodes {
			ptmdTemplate
			... on VodMedia { duration vodMediaType }
			... on LiveMedia { liveMediaType tvService start stop state }
		}
	}
}`;

const COLLECTION = `
fragment CollectionTile on ISmartCollection {
	id
	title
	canonical
	collectionType
	infoText
	contentOwner { title }
	teaser { description ${IMAGE} }
	... on ISeriesSmartCollection { countSeasons countEpisodes }
	... on MovieSmartCollection { video { id canonical currentMedia { nodes { ... on VodMedia { duration } } } } }
}`;

// Every kind of teaser a cluster, a search or a catalog can hold.
const TEASER = `
${VIDEO}
${COLLECTION}
fragment Tile on TeaserDocument {
	__typename
	... on Video { ...VideoTile }
	... on ISmartCollection { ...CollectionTile }
	... on MetaCollection { id title canonical teaser { ${IMAGE} } }
	... on CuratedCollection { id title canonical teaser { ${IMAGE} } }
	... on Catalog { id title canonical }
	... on LiveTv { id title canonical }
}`;

// A curated page (the front page, a theme page): its hero carousel and its rows.
export const CURATED_PAGE = `
${TEASER}
query CuratedPage($canonical: String!) {
	curatedCollectionByCanonical(canonical: $canonical) {
		id
		title
		teaser { description }
		heroModule { __typename ... on StaticContentCarousel { items { nodes { ...Tile } } } }
		modules {
			nodes {
				__typename
				id
				... on StaticHorizontalCluster { title items { nodes { ...Tile } } }
				... on StaticGridCluster { title items(first: 48) { nodes { ...Tile } } }
				... on DynamicHorizontalClusterList { configuration maxCluster maxTeaser }
			}
		}
	}
}`;

// The live page: the channels' streams up top, event streams in the rows.
export const LIVE_PAGE = `
${TEASER}
query LivePage {
	specialPageByCanonical(canonical: "livetv-100") {
		... on LiveTv {
			heroModule { items { nodes { ...Tile } } }
			modules {
				nodes {
					__typename
					... on StaticHorizontalCluster { title items { nodes { ...Tile } } }
				}
			}
		}
	}
}`;

export const EPG_NOW = `
query EpgNow($filter: EPGFilter!) {
	epg(filter: $filter) { broadcaster { id now { title airtimeBegin airtimeEnd } } }
}`;

export const SEARCH = `
${TEASER}
query Search($query: String!, $first: Int, $after: Cursor) {
	searchDocuments(query: $query, first: $first, after: $after) {
		pageInfo { hasNextPage endCursor }
		suggestions { text }
		results { item { ...Tile } }
	}
}`;

export const CATALOG = `
${TEASER}
query Catalog($tabIndex: Int, $after: Cursor) {
	specialPageByCanonical(canonical: "sendungen-100") {
		... on Catalog {
			tabs { nodes { title index count } }
			content(filterBy: { tabIndex: $tabIndex }, after: $after, first: 48) {
				pageInfo { hasNextPage endCursor }
				nodes { ...Tile }
			}
		}
	}
}`;

export const META_CONTENT = `
${TEASER}
query MetaContent($id: String!, $input: MetaCollectionContentInput!) {
	metaCollectionContent(collectionId: $id, input: $input) {
		tabs { id label }
		pageInfo { hasNextPage endCursor }
		smartCollections { ...Tile }
	}
}`;

export const RECOMMENDATIONS = `
${TEASER}
query Recommendations($configuration: String!, $collectionId: String!, $input: RecommendationInput!, $maxClusters: Int, $maxTeasers: Int) {
	clusterlist(configuration: $configuration, collectionId: $collectionId, input: $input, maxClusters: $maxClusters, maxTeasersPerCluster: $maxTeasers) {
		clusters { clusterLabel items { ...Tile } }
	}
}`;

// The seasons of a show and one page of one season's episodes. Only series and
// the plain collections have seasons; a movie carries its one video instead.
const SEASONS = `
	seasonList: seasons(first: 100) { nodes { number title countEpisodes } }
	seasons(first: 1, offset: $seasonIndex) {
		nodes {
			number
			episodes(first: 48, after: $after, sortBy: $sortBy) {
				pageInfo { hasNextPage endCursor }
				nodes { ...VideoTile }
			}
		}
	}`;

export const COLLECTION_PAGE = `
${VIDEO}
${COLLECTION}
query CollectionPage($canonical: String!, $seasonIndex: Int!, $after: Cursor, $sortBy: [VideosConnectionSortByInput!]) {
	smartCollectionByCanonical(canonical: $canonical) {
		__typename
		...CollectionTile
		... on ISeriesSmartCollection { ${SEASONS} }
		... on DefaultNoSectionsSmartCollection { ${SEASONS} }
		... on DefaultWithSectionsSmartCollection { ${SEASONS} }
	}
}`;

export const VIDEO_BY_CANONICAL = `
${VIDEO}
query VideoByCanonical($canonical: String!) {
	videoByCanonical(canonical: $canonical) { ...VideoTile }
}`;

export const VIDEOS_BY_IDS = `
${VIDEO}
query VideosByIds($ids: [String!]!) {
	videosByIds(ids: $ids) { ...VideoTile }
}`;

export const COLLECTION_BY_ID = `
${COLLECTION}
query CollectionById($id: String!) {
	smartCollectionById(id: $id) { __typename ...CollectionTile }
}`;
