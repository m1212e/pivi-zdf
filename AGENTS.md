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
  `www.zdf.de` serves the front page, `api.zdf.de` the stream manifests, `ngp.zdf.de` the player
  configuration, and `*.akamaized.net` / `*.akamaihd.net` are where the streams themselves live.
- `main.ts`: connects the app to pivi with `defineApp`: the front page's videos, search over
  them, and the playback session (a card's sessionId is the video id, which `resolveStream`
  maps to its stream manifest).
- `api.ts`: ZDF's mediathek, reverse-engineered the same way streamlink and yt-dlp do it. The
  API token rides inside www.zdf.de's Next.js payload, the player id comes from ngp.zdf.de, and
  each video's ptmd manifest lists its HLS and mp4 formats. The token, the endpoints and the
  payload shapes were verified against the live site.

## What is implemented

The mediathek's front page (the teasers it embeds, typically a couple dozen current videos and
trailers), search over those titles, and playback: a video's HLS master plays through pivi's
player, with its mp4 as a single-file fallback. Everything is anonymous; German public
broadcasting has no accounts.

Not implemented: the full catalog (ZDF's search endpoint refuses the front page's token, and
rubric pages only load their content client-side, so the app browses what the front page lists),
subtitle tracks (the manifest lists them per audio track in a format pivi's player does not
take), images (the payload carries none).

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
