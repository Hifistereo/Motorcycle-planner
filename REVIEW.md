# Routing review — 5 September 2026

Route creation from Riga was blocked by a real server-side profile parse error.
The corrected app creates point-to-point routes and round trips. It is a working
prototype, but does not yet match Kurviger or Stegra in loop quality or features.

## Verified fixes

- BRouter rejected the original profile with `unknown lookup value: concrete:plates`.
  Both `concrete:plates` and `chipseal` are lookup aliases; profile expressions now
  use the canonical `concrete` and `paved` values. A checked-in public lookup snapshot
  validates profile references during unit testing.
- Failed profile initialization no longer remains permanently cached. The user can
  retry a failed route without reloading the app.
- Disconnected road sections returned as HTTP 400 are recognized as geographical
  failures and skipped during loop generation. Profile/network failures retain their
  cause; server timeouts do not discard already successful loop candidates.
- Default loop candidates cover all three intended compass sectors. Previously the
  six-attempt budget exhausted itself before reaching the third sector.
- Routing requests time out after 30 seconds instead of waiting indefinitely.
- Editing/clearing waypoints cancels outdated routing and generation. Late responses
  cannot resurrect a cleared route. Added Retry route and Cancel generation controls.
- Routes arriving before the map style loads are rendered once the map is ready.
  Completed routes fit into view; map resizing follows panel resizing.
- Hiding the mobile panel now gives the map the full viewport instead of zero height.
- Motorcycle access is evaluated directly for ways and nodes. Car access no longer
  overrides an explicit motorcycle restriction.
- The browser test now works on Windows, asserts outcomes, saves screenshots under
  `output/playwright`, and tests mobile layout, saving, and cancellation.

## Evidence

`npm test`: 79 tests passed; the opt-in live test is skipped by default.
`npm run build`: passed, with the existing large MapLibre chunk warning.
`npm run e2e`: passed using Microsoft Edge with simulated BRouter responses and a
minimal map style. This checks UI integration, not live map coverage or road quality.

`LIVE_BROUTER=1 npx vitest run test/live.test.ts`: passed against public BRouter
1.7.10 using the final profile. The final run took approximately 37 seconds.

- Start: Riga, longitude 24.1052, latitude 56.9496.
- Destination: Salaspils area, longitude 24.349, latitude 56.820.
- Returned distance: **31,161 m**, with road/surface tags and elevation.
- Speed-override probe confirmed per-request profile parameters are honored.
- A **100 km**, any-direction round trip returned these ranked candidates:

| Distance | Estimated retracing |
| --- | --- |
| 152.8 km | 14% |
| 64.7 km | 34% |
| 111.5 km | 40% |

The captured Riga response is `test/fixtures/riga.real.json`. Live route geometry
can change when upstream map data or the public service changes.

## Remaining gaps

1. **Loop quality needs further algorithm work.** The ranking heavily penalizes
   overlap, so a 153 km route can rank above a 112 km route for a 100 km request.
   Generated via points can land on disconnected roads or near the Gulf of Riga.
   Better road-aware waypoint selection and stronger distance constraints are the
   next priorities. Current distance and retracing figures must be reviewed by the rider.
2. **Curviness uses road classes to bias routing.** Actual bend geometry is analyzed
   afterward. This does not reproduce Kurviger's routing algorithm.
3. **Paved-only is a preference, not a guarantee.** At zero unpaved preference, the
   profile penalizes known unpaved roads rather than excluding them. Missing OSM
   surface tags also prevent a guarantee.
4. **The public routing service can interrupt expensive requests.** Successful
   generation was observed, not guaranteed availability. A supported/self-hosted
   routing backend would improve operational control.
5. **Feature scope remains smaller.** This app has no place/POI search, time-targeted
   round trips, offline navigation, account synchronization, or turn-by-turn UI.
   GPX import/export, local saving, URL sharing, and analysis have automated coverage;
   real GPS-device interoperability and on-road navigation were not tested.

Reference scope: [Kurviger getting started](https://docs.kurviger.com/web/getting_started),
[Stegra](https://stegra.io/), and
[Stegra time-based round trips](https://blog.stegra.io/2025/10/15/stegra-roundtrip-time-based-adventure-curvy-mtb-walk/).
Profile compatibility follows the [BRouter profile developer guide](https://github.com/abrensch/brouter/blob/master/docs/developers/profile_developers_guide.md)
and the server's public lookup definitions.
