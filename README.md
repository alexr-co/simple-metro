# Simple Metro

A fast, real-time arrivals board for the Washington DC Metro.
**Live:** https://metro.alexr-co.com

## What it does
- Real-time train predictions for every WMATA Metrorail platform — up to 5 upcoming
  trains per direction with real predicted arrival times and car counts — plus service
  incidents and the full station list.
- A per-station **Info tab**: whether the station is open now, first/last trains today,
  street address with a maps link, live elevator/escalator outages, and service alerts.
- Clean per-station URLs (e.g. `/stations/dca`, `/stations/dupont-circle`) with short
  aliases for airports and well-known stops.

## How it works
One **Cloudflare Worker** serves the whole site:

- **The app** (`src/`): a React 19 + TypeScript single-page app built with Vite and
  served as the Worker's static assets. Unknown paths like `/stations/dca` get
  `index.html`, and the app routes them. Security and cache headers are in
  `public/_headers`.
- **The API** (`worker/index.ts`): `/api/wmata/*`, a small JSON API over WMATA's
  feeds. The WMATA key stays on the server.
- **The cache**: a **Durable Object** (`WmataCache`) holds one shared copy of all
  WMATA data for every user, pinned to eastern North America. There are no scheduled
  jobs. When a request finds a piece of data older than its max age, the Durable
  Object fetches a fresh copy, stores it, and answers. Requests that arrive during a
  fetch share it.

| Data | Max age | Source |
|---|---|---|
| Predictions | 5 s | GTFS-RT TripUpdates + VehiclePositions |
| Incidents | 1 min | `Incidents` |
| Elevator/escalator outages | 5 min | `ElevatorIncidents` |
| Stations, first/last trains | 1 day | `jStations`, `jStationTimes` |

So WMATA traffic follows usage: none when nobody has the app open, and at most
~35,000 calls a day even with someone watching around the clock, under WMATA's
50,000/day limit. If a fetch fails, the last good copy keeps being served, and the
app's "updated Xs ago" label shows its real age.

### API
| Route | Returns |
|---|---|
| `/api/wmata/board/:codes` | What the app polls: predictions and incidents, plus `ts` (when the predictions were fetched) and `nextInMs` (when they go stale) |
| `/api/wmata/stations` | All stations, with address and coordinates |
| `/api/wmata/incidents` | Current service incidents |
| `/api/wmata/station-times/:codes` | First/last trains by weekday |
| `/api/wmata/elevator/:codes` | Elevator/escalator outages |
| `/api/wmata/health` | Liveness check |

`:codes` is one to eight platform codes, comma-separated (e.g. `A01,C01` for Metro
Center's two platforms). The app polls `/board` just after `nextInMs`, so each poll
gets a fresh snapshot.

### Data sources
Predictions come from WMATA's **GTFS-Realtime** feeds — a public, binary (protobuf)
transit-data standard — instead of the legacy JSON prediction endpoint, which only
reports the nearest ~3 trains per platform:

- **TripUpdates** (`rail-gtfsrt-tripupdates.pb`) — real predicted arrival times for every
  upcoming train at every remaining stop (the same source wmata.com uses). This is the
  arrivals board, extended to ~45 minutes out.
- **VehiclePositions** (`rail-gtfsrt-vehiclepositions.pb`) — supplies each train's car
  count (6 or 8), joined onto its predictions by `trip_id`.

Both feeds are decoded by a small, **dependency-free protobuf reader** in
`worker/index.ts` that reads only the handful of fields we need — no `.proto` schema
compiler and no `protobufjs` dependency. If the GTFS-RT feed is unavailable, the
Worker falls back to WMATA's legacy `GetPrediction` JSON endpoint (nearest ~3 trains)
so the board never goes blank.

The **Info tab** uses the classic JSON endpoints: station address and coordinates come
with the `jStations` list, first/last trains from `jStationTimes`, and outages from
`ElevatorIncidents`.

## Development

### In GitHub Codespaces (nothing installed on your computer)
1. For live data, add a Codespaces secret named `WMATA_KEY` at
   [github.com/settings/codespaces](https://github.com/settings/codespaces) and give it
   access to this repo. Use a separate WMATA key from production's (e.g. your
   secondary key), so it can be rotated without touching the live site.
2. On the repo page: **Code → Codespaces → Create codespace**. Setup runs `npm ci` and
   writes the secret to `.dev.vars` (gitignored).
3. Run `npm run dev` and open the forwarded port 5173.

The same setup works locally in VS Code with Docker via the devcontainer
(`.devcontainer/devcontainer.json`).

### On your own machine
Needs Node 24.
```bash
npm install
echo "WMATA_KEY=your-key" > .dev.vars   # optional: live data (gitignored)
npm run dev                             # app + API on http://localhost:5173
```
`npm run dev` runs the Worker inside the Vite dev server (via `@cloudflare/vite-plugin`)
in the real Workers runtime, Durable Object included. Without a key, the app still
loads with its built-in station list, but arrivals and the Info tab can't load.

### Commands
| Command | Does |
|---|---|
| `npm run dev` | App + API with hot reload |
| `npm run lint` | ESLint |
| `npm test` | Unit tests (Vitest): protobuf reader, fuzzy matcher, validation |
| `npm run build` | Typechecks the app and the Worker, then builds both into `dist/` |
| `npm run check` | All of the above, as CI runs them |
| `npm run preview` | Builds and serves the production output locally. It doesn't load `.dev.vars`, so API data calls fail; use it to check the built site and its headers. |
| `npm run deploy` | Builds and deploys from your machine (see below) |
| `npm run tail` | Streams logs from the live Worker |

## Deploy
**Push to `main`.** The `CI` workflow runs lint, tests and build on every pull request.
On `main` it then deploys the app and the API together with `wrangler deploy`.

`npm run deploy` does the same deploy from your machine using your own
`npx wrangler login`, but skips the checks.

The Worker's `WMATA_KEY` is a Cloudflare secret, set once and kept across deploys:
```bash
npx wrangler secret put WMATA_KEY
```

### CI configuration (GitHub repo settings)
| Secret | Purpose |
|---|---|
| `CLOUDFLARE_API_TOKEN` | API token that can deploy Workers and manage Workers routes on the zone |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |

Actions in the workflow are pinned to commit SHAs; bump the SHA and the version
comment together when updating.

### Domain
The Worker's route (`metro.alexr-co.com/*` in `wrangler.toml`) sends every request
for the domain to it. The DNS record must stay **Proxied** (orange cloud) in
Cloudflare; whatever origin it points at is never contacted.

## Tech
React 19 · TypeScript · Vite · Cloudflare Workers (static assets + Durable Objects) ·
WMATA GTFS-Realtime (protobuf)
