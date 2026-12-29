# Motorcycle Planner

A web route planner for motorcyclists, in the spirit of Kurviger and Stegra:
pick how twisty, how small, how unpaved and how technical you want the roads,
then either plan between waypoints or have a round trip generated for you.

Built on [BRouter](https://brouter.de) and [OpenStreetMap](https://www.openstreetmap.org).
No API keys, no account, no backend — it is a static site.

**Use it at <https://hifistereo.github.io/Motorcycle-planner/>**, on a phone or a
computer. There is nothing to install.

## Riding a route

Tap **Start navigation** when the route is ready. Mount the phone, keep the page open and
the screen on: a web page gets no positions while the phone is locked or shows
another app.

- **The planned line never changes.** Leave it, and the app looks for a road back to a
  place *ahead*, with the same route style. Ride beside the route, or start it from
  another side of town, and that place moves on with you. It never goes past a stop you
  have not visited; if one holds you back, a **Skip stop** button appears. To ride the
  whole route from its beginning, tap **More**, **Go to the start first**.
- **Suggested join** is a guess from the map, in a straight line. **Join here** is where
  a road calculated by the server gets onto the route.
- **Weak GPS** pauses the turns. Up to 100 m of error a road to the route is still
  looked for; beyond that the app keeps your last sure place and waits.
- **Stops and shaping points.** In the list of stops, each point in between is a
  *stop*, which must be visited, or a *shaping point*, which only gives the route its
  shape and may be passed by. Your own points are stops; those of a generated round
  trip are shaping points. A stop is only skipped when you tap **Skip stop**.
- **Voice** is in English and can be muted. Try **Test voice** before you leave.
- **Interrupted?** Reload the page, or open it again within 48 hours, and it offers to
  resume the same calculated route, with nothing calculated again.
- **Offline** the ride goes on along the loaded route. The map may stay blank, a way
  back cannot be calculated, and the page cannot be reloaded.

**Google Maps (approximate)** and **Waze** open those apps instead. Both choose their
own roads: Google Maps gets up to three points on the way, Waze only the destination.

## How far a route can go

The routing server can only calculate routes up to a certain length. Once the start is
placed, the area out of reach is darkened. A pin dragged there turns grey, and a point
cannot be placed there: the plan stays as it was and a notice gives the distance and
the limit. Plans from links, files and saved routes are always opened, even if too long.

## Starting over

**Clear**, on the map beside **Fit route**, removes the whole plan in one tap. **Undo** brings
it back until you place the next point. Saved routes and the route style stay as they are.

## Sharing a route

- **Share route** or **Copy link** sends the plan: the stops and their names, the
  route style, the round trip settings and the direction a round trip sets off in.
  The route is calculated again when the link is opened, so it can differ if the
  map data or the routing server has changed. Anyone with the link can see the
  stops, including the start.
- **Share GPX** or **Export GPX** gives the exact track, for a navigation app or a
  GPS. Some browsers cannot share GPX files; there the file is downloaded.

Both need a finished route. They are off while a route is being calculated, after a
failure, and while suggested round trips are waiting for a choice.

Opening a link never replaces your own unfinished plan. That stays on your device
until you open or discard it.

## What is stored, and where

Saved routes, the unfinished plan, the route style and the last map position are kept
in this browser only. So is a ride under way, until it is finished or ended. **Clear stored data**, at the bottom of the panel, deletes them.
If the browser blocks storage the planner still works, but a reload loses the plan.

To calculate a route, its stops are sent to the public BRouter server; the map comes
from OpenFreeMap. Your location is read when you tap **My location**, which only
moves the map, and during a ride. A ride sends it to the BRouter server only to find a
road to the start or to the route.

## How it works

OpenStreetMap has no "curviness" tag, and BRouter scores individual ways rather
than the shape of the line they form. So the app works in two halves:

```
criteria  ->  motorcycle.brf + profile:<var> overrides   (bias the search)
          ->  BRouter GeoJSON: geometry, elevation, way tags
          ->  measure what actually came back               (curvature, surface, climb)
          ->  score it against what was asked for           (ranks generated loops)
```

Two things are kept deliberately separate, because riders experience them
separately:

- **Curviness** is geometry — bend density, corner size, how much of the route
  is long straights.
- **Difficulty** is surface and terrain — `surface`, `smoothness`, `tracktype`,
  gradient.

A smooth alpine pass is very twisty and not difficult. A straight rutted gravel
track is the reverse. Collapsing both into one number loses that.

### Curvature is measured on a resampled line

Polylines are digitised at very uneven vertex density, so counting raw heading
changes would rate a finely-traced motorway as curvier than a coarsely-traced
mountain road. Every measurement therefore runs on a line resampled to 20 m
spacing, with headings taken over 40 m windows, and turning accumulated into
whole bends before a 5° noise floor is applied — a floor applied per step would
erase long sweepers, which turn through plenty of degrees a fraction at a time.

### Round trips are skeletons, not circles

`radius = target / 2π` mispredicts distance badly, because the start is not on
that circle. Instead the generator places rotated loop skeletons (triangle, wide
triangle, diamond, asymmetric). It measures the routed result and uses remaining
requests to repair problematic vias and adjust distance.

Generation now starts with four geographically spread candidates and shares an
eight-GET budget across search, repair, distance adjustment and HTTP retries.
Automatic vias at the ends of detected spurs are moved to their junctions and
the complete route is recalculated; the track is never cut or joined by beelines.

Candidates are filtered by the rider's out-and-back limit, then ranked with
routes within ±15% of the target distance first. Near-duplicate options are
removed. Results appear progressively and choosing one stops further work.

Candidates are also scored on criteria match and shape:

- **overlap**, the share of the route that retraces itself (catches "30 km out,
  same 30 km back", which distance and surface scores cannot see),
- **self-intersections**,
- **enclosed area** relative to length.

## The BRouter profile

`src/routing/brouter/motorcycle.brf` is a new profile, not a fork of a bicycle
one. Access rules and the cost model come from BRouter's own `moped.brf` (which
already carries `motorcycle=` / `motor_vehicle=` handling); motorways are
allowed, which `moped.brf` does not do. The tunable switch vocabulary follows
`car-vario.brf`, but not its kinematic energy model — that optimises for
efficiency, which is the wrong objective for a ride.

Criteria are sent per request as `&profile:<var>=<value>`, so moving a slider
costs one GET rather than a profile upload.

Two details that are easy to get wrong, both verified against BRouter's source:

- Overrides are injected via `Float.parseFloat`
  (`BExpression.createAssignExpressionFromKeyValue`), so **booleans must be sent
  as `1` / `0`**, never `true` / `false`.
- A tag only appears in the response's `WayTags` column if the profile
  references it — hence the `dummyUsage` assignments at the end of the way
  context.

`motorcycle.brf` is not a stock BRouter profile, so the client uploads it once
per server (`POST /brouter/profile` → `custom_<id>`) and caches the id in
`sessionStorage`.

## Getting started

```bash
npm install
cp .env.example .env.local   # optional
npm run dev
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build into `dist/` |
| `npm run test` | Unit tests |
| `npm run typecheck` | Types only |
| `npm run e2e` | Browser run against a stubbed BRouter and map style |
| `node test/e2e/mobile.e2e.mjs` | The same for phones: layout, touch, sharing, drafts. `E2E_BROWSER=webkit` for Safari's engine |
| `node test/e2e/navigation.e2e.mjs` | Simulated rides, with the same settings |

Run `npm run build` before `npm run e2e`. The latter serves the built app and drives a real browser with the
network stubbed: clicking the map, the profile upload, criteria reaching the
request as `profile:` overrides, route parsing and analysis, round-trip
generation, cancellation, saving, mobile layout and GPX export. For a build made with
`VITE_BASE`, set the same value when running the browser tests. On Windows it uses
installed Microsoft Edge; elsewhere run `npx playwright install chromium` once.
Set `PLAYWRIGHT_EXECUTABLE_PATH` to use a specific browser executable.

The live Riga integration check is opt-in because it uploads `motorcycle.brf`
to the public routing server and makes several route requests. In PowerShell:

```powershell
$env:LIVE_BROUTER = '1'
npx vitest run test/live.test.ts
Remove-Item Env:LIVE_BROUTER
```

See [the September 2026 review](REVIEW.md) for verified fixes and remaining gaps.
See [the out-and-back quality update](QUALITY-UPDATE.md) for the new controls,
algorithm, performance measurements and live Riga results.

Configuration (`.env.local`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_BROUTER_URL` | `https://brouter.de/brouter` | Routing endpoint |
| `VITE_MAX_LEG_KM` | 320 for `brouter.de`, else none | Longest single leg, in a straight line |
| `VITE_MAP_STYLE` | OpenFreeMap Liberty | MapLibre style URL |
| `VITE_MAP_STYLE_NIGHT` | OpenFreeMap Dark | The same for riding at night |
| `VITE_BASE` | `/` | Path the site is served from |

All `VITE_*` values end up in the public site, so never put a secret in one.

## Publishing

`.github/workflows/pages.yml` publishes `main` to GitHub Pages. It typechecks, runs
the unit and browser tests on the build made for the site's address, and then
publishes those same files. If anything fails, the previous version stays online.
Branches and pull requests are tested but can never publish.

- **First time only:** Settings → Pages → Build and deployment → Source →
  **GitHub Actions**.
- **Publish:** merge to `main`.
- **Run it again:** Actions → Deploy to GitHub Pages → **Run workflow** on `main`.
- **Roll back:** press **Revert** on the pull request that broke it and merge the
  revert. The previous version is then tested and published again.

### Self-hosting BRouter

The public server is fine for trying this out and is the wrong thing to depend
on for real use. BRouter runs as a standalone HTTP server; pointing
`VITE_BROUTER_URL` at your own instance is the only change needed, and gives you
control over concurrency, timeouts, request limits and how often the OSM data is
refreshed.

## Known limitations

- **Curviness at routing time is a road-class proxy.** BRouter cannot see bend
  geometry, so the profile biases towards the classes of road that tend to bend,
  and true curvature is only measured afterwards. Routes will not match
  Kurviger's, whose curvy routing is proprietary.
- **Round-trip generation uses at most eight routing GETs**, including retries,
  plus profile initialization. By default 5 km of out-and-back riding is allowed,
  counting both directions; roads shared within 1.5 km of the start are free,
  because most start points have only one way out. Loops shorter than half or
  longer than 1.5 times the target are not offered. If nothing qualifies,
  generation says why rather than silently relaxing the limit.
- **Backtracking is a geometry estimate.** Exact reverse edges are combined with
  direction-aware sampled matching (20 m spacing, 15 m proximity, 150° reversal,
  at least 100 m continuous approximate matching). Nearby parallel roads can be
  ambiguous without road identities. Analysis runs in a Web Worker in browsers.
- **Surface analysis depends on the server returning way tags.** If the
  `messages` block is missing, the app says so and falls back to geometry and
  elevation only rather than implying a fully paved route.
- **Many roads have no surface tag.** Untagged tracks count as unpaved. Other
  untagged roads are reported as unknown, never as paved, and cost a little more
  when the unpaved slider is low, so a "paved" route can still contain some.
- **The public BRouter server limits how long a route can be.** One leg can be up to
  320 km in a straight line; with stops on the way the whole can be somewhat longer,
  about 400 km. The limit was measured in the Baltics (`src/routing/reach.ts`). In
  denser road networks, such as Germany's, shorter routes can fail as well.
- **It also has no SLA** — rate limits and occasional downtime. When it is busy it
  stops short routes too; those are tried up to three times.
- **No accounts or sync.** Saved routes live in `localStorage` in one browser and
  are lost when site data is cleared; sharing goes through the URL instead.
- **Phones are tested in emulation**, with Chromium and with WebKit, Safari's engine.
  Dragging and pinching the map in WebKit cannot be automated and needs a real iPhone.
- **Riding directions know the road network, not the road.** There are no street names,
  traffic, closures or speed limits. A way back needs a connection and takes the server
  seconds, and it can begin with a U-turn. Parallel roads look the same to GPS until
  they part. After a longer gap in the signal, stops on the part of the route that was
  covered meanwhile count as visited.
- **GPX files do not say which points are stops.** Opened again, all of them are.
- **No POI search yet** — no fuel, food, viewpoints or place search. Planned,
  deliberately out of scope for now.

## Licence and data

Routing by BRouter, map data © OpenStreetMap contributors (ODbL). This project
reimplements the *concepts* Kurviger and Stegra popularised; it contains none of
their code, branding or assets.
