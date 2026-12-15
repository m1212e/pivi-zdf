# ZDF Mediathek, a pivi app

This is an app for pivi, a TV box. It is a small program that the pivi host runs in a sandbox and
talks to over JSON-RPC on stdin/stdout. It sends data (home cards, screens as a tree of nodes)
and answers requests. The host renders everything.

**Read `node_modules/@pivi/sdk/skills/pivi-app/SKILL.md` first.** It is the guide to building a
pivi app, and `node_modules/@pivi/sdk/skills/pivi-app/references/protocol.md` is the exact
protocol. The comments in `node_modules/@pivi/sdk/src/*.ts` are the specification of every field.

## Files

- `manifest.json`: what the app is, which features it implements, and which hosts it may reach
  (`network.domains`). Every host the app contacts must be listed, or it fails silently in pivi.
  `www.zdf.de` serves the page with the API token and the images, `api.zdf.de` the GraphQL API,
  the stream manifests, the account (`/identity`) and the viewing history (`/usage-data`),
  `ngp.zdf.de` the player configuration, `utstreaming.zdf.de` the subtitles, `epg-image.zdf.de`
  some images. Streams come from `*.akamaized.net` / `*.akamaihd.net` (ZDF) and, for the ARD
  productions the Mediathek mirrors, from ARD's CDNs (`*.ard-mcdn.de`, `*.daserste.de`, ...).
- `main.ts`: the `browse` screen (sidebar: search, Startseite, Live-TV, Kategorien, A-Z,
  Mein ZDF; shows, categories and theme pages open on a stack with a Back button), the home
  cards, `resolveStream` (session id `v:<canonical>`) and `resolveNext` (context = the show).
- `client.ts`: the transport. The anonymous `api-auth` token is read from www.zdf.de's page
  (`apiAuthToken`) and read again when ZDF refuses it.
- `queries.ts`: the GraphQL documents, trimmed copies of what www.zdf.de's own client sends.
  The schema is not published and introspection is off: the website's queries live as Apollo
  ASTs in its JS chunks (`kind:"Document"`), which `graphql`'s `print` turns back into text.
- `zdf.ts`: every page as data (`Tile`s and rows): front page and theme pages
  (`curatedCollectionByCanonical`), recommendation rows (`clusterlist`), live page and EPG,
  search (`searchDocuments`), A-Z (`specialPageByCanonical("sendungen-100")`), categories
  (`metaCollectionContent`), shows with seasons (`smartCollectionByCanonical`).
- `stream.ts`: the ptmd manifest to a stream: HLS master of the main audio track (audio
  description rides along as a second rendition), mp4 fallback, WebVTT subtitles.
- `account.ts`: the optional ARD-ZDF login. ZDF's TV apps sign in with e-mail and password, so
  this does too: `POST /identity/login` (form, `grant_type=password`) gives a session token,
  kept in `/storage`. With it: `/identity/userdetails` (the Merkliste as `favourites`) and
  `/usage-data/user-histories/<user id>/seamless-view-entries` (playback positions, which feed
  continue watching and the personal recommendation rows).
- `i18n.ts`: the app's own words in German and English. ZDF's content stays German.
- `fixtures/`: recorded (trimmed) API answers for the tests.

## What is implemented

The front page with its hero and rows (ZDF's recommendation rows included), live TV (the seven
channels with what runs now, plus event livestreams, upcoming ones with their start time),
categories, A-Z, search with live results, suggestions and recent searches, show pages with a
season picker and paging, playback with subtitles and the quality picker, autoplay of the next
episode for series, and the optional account: Merkliste, continue watching (also as home
cards with progress) and personal recommendations.

Resume and progress: videos start where they were left (`startPosition`). Signed in, from the
account's seamless-view history; `onPlaybackProgress` writes the position back with
`PATCH usage-data/user-histories/{userId}/playbackHistory/entries`
(`{entries: [{externalId: <video id>, duration, eventDate, currentPosition}]}`, seconds, as
zdf.de's player does) at most once a minute while playing and on pause, stop and end. Signed
out, positions stay in `/storage/progress.json` (`progress.ts`).

Not implemented: bookmarking from the app, sign-language and audio-description variants as separate choices.
Live channels and many ARD productions are geo-blocked outside Germany (HTTP 403).
The sign-in, Merkliste, history and progress paths were written from the website's code and checked
against the live login endpoint, not yet with a real account.

## Commands

- `bun install`
- `bun run dev`: run the app against a fake pivi host. Try `status`, `dashboard`, `screen main`,
  `domains`, `problems`. `bun run dev -- --exec "domains"` runs commands once and exits non-zero
  when the host would reject something.
- `bun run validate`: static checks. `bun test`, `bun run typecheck`.
- `bun run image`: bundle the app and build its image from `Containerfile` with buildah
  (or podman).
- `bun run publish -- <registry>/<repository>`: build and push to any OCI registry, tagged with
  the manifest version and `latest`.

## Tools for agents

`pivi-app mcp` serves the dev harness as MCP tools (validate, start, status, screen, event,
stream, domains, problems, logs, build), registered for Claude Code in `.mcp.json`.
`bun run dev -- --preview` also shows the screens in a browser.

## Rules

- The app is bundled into one file with tsdown and runs on Node (`Containerfile`), and
  `bun run dev` runs that same bundle on Node. Use web standards and `node:` built-ins: no
  `Bun.*`, no `Deno.*`. Bun is the package manager and test runner, not an API.
- Never write to stdout: it is the protocol channel. Use `app.log` or `console.error`.
- Declare a feature for every handler you add, and add every contacted host to `network.domains`.
- Run `bun run dev` and check `problems` and `domains` after every change that touches the network
  or what the app publishes.
