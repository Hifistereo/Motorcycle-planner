# Round-trip quality update — 5 September 2026

> Historical record. Defaults, start access and via repair have changed since;
> the README describes the current behaviour.

Implemented the approved out-and-back controls, detection, generated-via repair,
distance-first ranking, progressive results, duplicate removal and worker analysis.

## Rider-facing behaviour

- **Allow out-and-back sections** is off by default. When enabled, its default
  allowance is 10 km, editable up to the target distance. Both directions and
  shared access at the start count toward the total.
- Only candidates within that allowance can be selected. A failed search reports
  the smallest observed out-and-back total and suggests changing the limit,
  direction or start. It does not silently relax the limit.
- Candidates show distance deviation and estimated out-and-back kilometres.
  Routes within ±15% of target rank ahead of routes outside that range. Selected
  route sections are highlighted in yellow.
- Settings survive saved routes and shared links. Legacy data defaults to disabled.

## Implementation

- Exact reverse edges are preferred; approximate reverse passes use 20 m samples,
  15 m proximity, 150° direction difference and 100 m continuous matches per pass.
  Exact reverse runs under 25 m are ignored as short manoeuvres. Intervals are
  merged so multiple detections cannot double count travelled distance.
- Generator-owned vias at excursion tips are moved to their junctions, followed
  by full BRouter recalculation and fresh analysis. User route points and the
  start/finish remain fixed. Export still uses the complete returned geometry.
- Four initial seeds leave room for repair, distance adjustment and replacements.
  Eight HTTP GETs is the shared cap, including retries; cached responses consume
  no HTTP budget. HTTP 429/5xx and network failures can retry; deterministic
  failures and watchdog responses do not repeatedly consume the same candidate.
- Eligibility filtering precedes ranking. Candidates sharing at least 85% of the
  shorter route's sampled geometry are consolidated. Three distinct on-target
  candidates stop the search early; choosing any progressive result cancels work.
- Browser analysis and candidate similarity run in a Web Worker. Evaluation
  results are cached for the lifetime of a generation. Cancellation terminates
  the worker and prevents stale results from changing state.

## Validation

- **100 local tests passed**, with the two live checks excluded by default.
- Production build passed; the existing MapLibre chunk-size warning remains.
- Microsoft Edge desktop/mobile tests passed: new controls, persisted settings,
  progressive selection, cancellation, GPX export and worker creation.
- Synthetic feedback fixture correctly detects approximately **17.96 km** across
  the 4.54 km and 4.44 km excursions. Tests also cover shared start access,
  resampling, offsets, parallel roads, crossings, short turns, interval merging,
  both-direction limit boundaries, repair, request budgets and old links/routes.
- Fixed 200/600 km analysis comparison on this machine: old analysis ~18/45 ms;
  new analysis ~37/102 ms. Additional detection costs CPU; the responsiveness
  improvement comes from moving it off the main thread, not claiming faster math.
  Browser testing additionally checks timer activity during a 600 km worker job.

## Live Riga outcomes

Start: longitude 24.1052, latitude 56.9496. Curvy preset, any direction.
The public service and road data can change; these are observations, not an SLA.

| Target | Allowance | Observed outcome | GETs | Approx. time |
| --- | --- | --- | --- | --- |
| 100 km | 0 km | No eligible route; smallest evaluated option ~2.5 km out-and-back | 8 | 6.4 s |
| 200 km | 0 km | No eligible route; smallest evaluated option ~19.8 km out-and-back | 8 | 7.9 s |
| 100 km | 10 km | One 133.9 km route, ~2.5 km out-and-back; +33.9% from target | 8 | 6.2 s |
| 200 km | 10 km | No eligible route | 8 | 9.5 s |

A subsequent enabled-limit run encountered server failures for both target
distances and failed the live test. This is recorded separately from expected
no-eligible-route outcomes; service failures are not counted as successful routing.
Further tuning of road-aware seed selection is still needed to find cleaner,
near-target Riga loops consistently within the fixed budget.

Run live checks explicitly in PowerShell (uploads the motorcycle profile):

```powershell
$env:LIVE_BROUTER = '1'
$env:LIVE_OUT_BACK_M = '0' # or '10000'
npx vitest run test/live.test.ts
Remove-Item Env:LIVE_BROUTER
Remove-Item Env:LIVE_OUT_BACK_M
```

Geometry cannot reliably distinguish every pair of very close parallel roads
without road identities. Metrics are labelled estimates. The original 3,523-point
GPX was not attached; the feedback reproduction is synthetic, not an independent
verification of that original ride. Road-class/surface preferences were unchanged.
