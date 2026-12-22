# Simple Metro

A fast, real-time arrivals board for the Washington DC Metro.
**Live:** https://metro.alexr-co.com

## What it does
- Real-time train predictions for every WMATA Metrorail platform — up to 5 upcoming
  trains per direction with real predicted arrival times and car counts — plus service
  incidents and the full station list.
- Station search that forgives typos ("roslyn") and knows other names: airport codes, former
  names and universities (`src/lib/station-search.ts`).
- Landmarks in the same search: "white house" lists up to three stations within about a
  10-minute walk, or the closest one if none is that near. The places are a built-in list
  (`src/lib/landmarks.ts`), so searches stay on the device. Walking times are estimates from
  the straight-line distance. Stations have an M and their line colors, landmarks a pin.
- A per-station **Info tab**: whether the station is open now, first/last trains today,
  street address with a maps link, live elevator/escalator outages, and service alerts. The tab
  shows how many alerts there are.
- A preview image and title when the link is shared in a message (`public/preview.png`, drawn from
  the map data by `node scripts/preview-image.mjs`, which needs Google Chrome).
- Clean per-station URLs (e.g. `/stations/dca`, `/stations/dupont-circle`) with short
  aliases for airports and well-known stops.
- On screens at least 860px wide and 460px tall (laptops, tablets and an open foldable like
  the iPhone Duo in landscape), a **live train map** beside the arrivals: a real-proportion map of
  the whole system with every train in service, centred on the selected station.
  - Click a station or its name to see its arrivals. Hovering an arrival highlights its train, and
    clicking either one follows the train: the track from there to its last stop lights up
    and the other lines fade. Clicking anywhere else
    on the map stops following.
  - Trains stopped mid-route for 2+ minutes show as held.
  - Stations affected by a service alert get a badge: the ones it names, and the ones between
    them when it's about a stretch of track. So do stations with an elevator out.
    Other stations on a line with an alert get an outlined one.
    Badges follow the station's name.
  - Zoom from the whole system down to a few stations with the buttons, by scrolling, or by
    pinching. The zoom level is remembered.
  - The map button hides it: the map slides away and the arrivals move to the centre.
- On smaller screens, the map button switches between the arrivals and the map, and its
  icon turns into a train while the map is showing. The map
  slides in from the right as the arrivals slide out; the station and the picker stay put.
  Drag with one finger, pinch with two, and tap a station or a train.
- Light and dark themes that follow the device, with a sun/moon button to pick one.
  The page around the app follows the chosen theme too, so iOS Safari's status bar and
  toolbar area match it.
- Phones in landscape get a two-column layout: the station, status and picker on the left,
  the arrivals on the right.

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
| Predictions and train positions | 5 s | GTFS-RT TripUpdates + VehiclePositions |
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
| `/api/wmata/board/:codes` | What the app polls: predictions and incidents, plus `ts` (when the predictions were fetched) and `nextInMs` (when they go stale). Add `?vehicles=1` for every train's position too (the live map does) |
| `/api/wmata/stations` | All stations, with address and coordinates |
| `/api/wmata/incidents` | Current service incidents |
| `/api/wmata/station-times/:codes` | First/last trains by weekday |
| `/api/wmata/elevator/:codes` | Elevator/escalator outages (`/api/wmata/elevator` for all stations) |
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
- **VehiclePositions** (`rail-gtfsrt-vehiclepositions.pb`) — every train's line,
  direction, current or next stop, and GPS position, plus its car count (6 or 8), which
  is joined onto its predictions by `trip_id`.

Both feeds are decoded by a small, **dependency-free protobuf reader** in
`worker/index.ts` that reads only the handful of fields we need — no `.proto` schema
compiler and no `protobufjs` dependency. If the GTFS-RT feed is unavailable, the
Worker falls back to WMATA's legacy `GetPrediction` JSON endpoint (nearest ~3 trains)
so the board never goes blank.

### The live map
On screens at least 860px wide and 460px tall the map sits beside the arrivals. On smaller
of those (under 1100px wide or 640px tall) the map's header drops the train count. The legend
under the map is always one line: its hint shows only where it fits. The map button in the
arrivals pane's top-right corner hides it: the map slides away and the arrivals pane slides to
the centre, a little wider. The choice is remembered, and while the map is hidden the app
doesn't download train positions or elevator outages.

On smaller screens the map and the arrivals take turns in the space between the station and
the picker. The app always opens on the arrivals there, and doesn't load the area map until the
map is first opened.

Zooming is continuous (`src/lib/map-view.ts`): pinching and scrolling keep the point under the
fingers or the pointer in place, and the buttons step between set levels.

Beside the map button, the sun/moon button switches between light and dark, with a short cross-fade. The app follows the
device's setting until someone uses that button; picking the device's own theme again goes
back to following the device.

The map is drawn at real proportions, over a map of the area that the app draws itself as
SVG: water, parks, the DC boundary, freeways, major roads, and the names of cities and towns.
Local streets appear as you zoom in. It's all US Census Bureau TIGER data (public domain),
so there are no map tiles, no outside requests and no account, and it stays sharp at any zoom.

The map comes from `scripts/system-map/build.py` (Python 3, no packages), which writes:

- `src/lib/system-map.ts`: station positions and line paths (loaded with the app).
- `src/lib/system-backdrop.ts`: the area map and place names. It's about 380 KB, so the app
  loads it only when the map opens.
- `src/lib/streets/*.json`: local streets within 3 km of a station, in 3 km squares. The
  map loads a square only when you zoom in on it.

It reads four saved files in `scripts/system-map/`:

- `latlon.json`: station coordinates, from WMATA's `jStations` list.
- `tracks.json`: the track between each pair of neighbouring stations, from WMATA's static
  rail GTFS (`shapes.txt`). `fetch_tracks.py` refreshes it; it needs a WMATA key in
  `WMATA_KEY` or `.dev.vars`.
- `geo.json` and `streets.json`: the DC boundary, water, National Park Service land, roads,
  streets and Census place names, from TIGERweb. `fetch_geo.py` refreshes them.

Each station is snapped onto its track, and points where WMATA's track data doubles back on
itself are dropped. Lines, stations and trains are sized in screen pixels
(`src/lib/map-geometry.ts`), so they stay readable from the whole-system view down to street
level, and lines that share track are offset side by side by the app. Where lines part, they stay
side by side until their tracks are apart. The build only reads the saved files, so CI can
rebuild the map without a network connection. To change the network, edit
`scripts/system-map/model.py` and run `python3 scripts/system-map/build.py`.

Downtown stations are too close together to name them all at once. So the app places the
labels itself at each zoom level (`src/lib/map-labels.ts`). It names the selected station
first, then the ends of the lines, then transfer stations, then whatever else fits without
overlapping. Place names go in after that, biggest place first, wherever they clear the
stations, their names and the lines.

Each train is drawn on its line's track. Trains fade in where they are when the map opens, then glide between
updates; one that jumps further than it could have driven fades in at its new spot. A stopped train sits at its station. A moving
one sits between its previous and next stations, at the point on the track closest to its
GPS position (`src/lib/train-position.ts`). Predictions carry no train id, so arrival rows are
paired with map trains by line, direction and destination, nearest train first.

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
Needs Node 24 or newer (e.g. `brew install node`).
```bash
# optional: keep npm's cache and logs inside the project instead of ~/.npm
printf 'cache=.npm-cache\nlogs-dir=.npm-cache/_logs\nupdate-notifier=false\n' > .npmrc
npm install
echo "WMATA_KEY=your-key" > .dev.vars   # optional: live data (gitignored)
npm run dev                             # app + API on http://localhost:5173
```
`npm run dev` runs the Worker inside the Vite dev server (via `@cloudflare/vite-plugin`)
in the real Workers runtime, Durable Object included. Without a key, the app still
loads with its built-in station list, but arrivals and the Info tab can't load. Wrangler's
logs go to the project's `.wrangler/` folder (set in `vite.config.ts`), so nothing is
written outside the project.

### Commands
| Command | Does |
|---|---|
| `npm run dev` | App + API with hot reload |
| `npm run lint` | ESLint |
| `npm test` | Unit tests (Vitest): protobuf reader, fuzzy matcher, validation, train placement, map zoom, station and landmark search |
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
