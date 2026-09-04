# Motorcycle Planner

A web route planner for motorcyclists, in the spirit of Kurviger and Stegra:
pick how twisty, how small, how unpaved and how technical you want the roads,
then either plan between waypoints or have a round trip generated for you.

Built on [BRouter](https://brouter.de) and [OpenStreetMap](https://www.openstreetmap.org).
No API keys, no account, no backend — it is a static site.

## Screenshots

> Captured by `npm run e2e` in CI, where tile servers and BRouter are both
> unreachable: **the map is a flat placeholder and the roads come from the test
> stub, not from OpenStreetMap.** The figures on screen are genuine output of
> the analysis code, just computed from synthetic geometry.

| | |
| --- | --- |
| ![The planner](docs/screenshots/planner.png) | ![Route analysis](docs/screenshots/analysis.png) |
| Waypoints and the planned line. | Twistiness and difficulty kept apart: a smooth sealed pass rates 39/100 twisty and still *Easy*. |
| ![Criteria](docs/screenshots/criteria.png) | ![Round trip](docs/screenshots/round-trip.png) |
| Four sliders and three switches up front, everything else behind Advanced. | Generated loops, scored on distance, criteria match and how much they retrace. |

<img src="docs/screenshots/mobile.png" alt="Mobile layout" width="300">

On a phone the sidebar becomes a bottom sheet under the map.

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
triangle, diamond, asymmetric), routes three of them against two BRouter
alternatives each, then runs an **adaptive pass**: it measures how much the real
road network wanders, rescales, and re-routes the best seeds.

Candidates are scored on distance, criteria match and — importantly — shape:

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
| `npm run test:coverage` | Unit tests with a coverage report |
| `npm run typecheck` | Types only |
| `npm run lint` | ESLint, type-aware |
| `npm run e2e` | Builds, then drives a browser against a stubbed BRouter and map style |

Set `SHOT_DIR=docs/screenshots` on the e2e run to refresh the images above.

### Live verification

`npm run verify:live` checks the app against a **real** BRouter server and real
tiles, rather than stubs. It uploads `motorcycle.brf` to the server, confirms
`profile:` overrides are honoured and that criteria actually change the chosen
roads, checks which OSM tags come back in `WayTags`, then routes two roads with
known character — the Stelvio Pass and the dead-flat Flevoland polder — and
asserts the measured twistiness, climb and hairpin count describe them
correctly.

It exits 1 only on a defect in this code. A public server that is down, busy or
rate-limiting produces a `SKIPPED` banner and exit 0, so a red build keeps
meaning "we broke something".

It also runs in CI (`.github/workflows/live-verify.yml`), on demand rather than
on every commit, since it makes about fourteen requests to a free public
service.

`npm run e2e` builds the app, serves it, and drives a real browser with the
network stubbed: clicking the map, the profile upload, criteria reaching the
request as `profile:` overrides, route parsing and analysis, round-trip
generation and GPX export. It asserts on all of it and exits 1 on a failed
check, so it runs on every commit in `ci.yml`. It needs
`npx playwright install chromium` once; set `CHROMIUM_PATH` if your browser
lives somewhere Playwright will not find on its own.

Configuration (`.env.local`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_BROUTER_URL` | `https://brouter.de/brouter` | Routing endpoint |
| `VITE_MAP_STYLE` | OpenFreeMap Liberty | MapLibre style URL |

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
- **Round-trip generation costs 6–8 routing requests** and is slow against a
  rate-limited public server. On a sparse road network the loops can still come
  out mediocre.
- **Surface analysis depends on the server returning way tags.** If the
  `messages` block is missing, the app says so and falls back to geometry and
  elevation only rather than implying a fully paved route.
- **The public BRouter server has no SLA** — rate limits, route-length caps and
  occasional downtime. Very long routes (roughly 500 km+, or many via points)
  may need splitting.
- **No accounts or sync.** Saved routes live in `localStorage` in one browser and
  are lost when site data is cleared; sharing goes through the URL instead.
- **Generated round trips can still pick up a little unpaved**, even with the
  Surface slider on Paved. Loop via points are placed at geometric offsets with
  no knowledge of the road network, and BRouter matches each to the nearest way
  — sometimes a forest track that the route then has to reach whatever it costs.
  Point-to-point routing honours the slider; snapping generated via points
  toward the network is the outstanding fix.
- **`maxTrackGrade` only filters tracks that carry `tracktype` in OSM**, which
  is roughly half of them. Ungraded tracks are handled by the Surface slider
  instead — the profile assumes an untagged `highway=track` is unpaved, which is
  right far more often than not but will occasionally penalise a sealed farm
  road.
- **No POI search yet** — no fuel, food, viewpoints or place search. Planned,
  deliberately out of scope for now.

## Licence and data

Routing by BRouter, map data © OpenStreetMap contributors (ODbL). This project
reimplements the *concepts* Kurviger and Stegra popularised; it contains none of
their code, branding or assets.
