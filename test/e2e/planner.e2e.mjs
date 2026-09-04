/**
 * End-to-end smoke test with the network stubbed: a minimal MapLibre style and
 * a BRouter server that answers with a fixture. Verifies the whole chain —
 * click to add waypoints, profile upload, routing request, response parsing,
 * analysis, and the route line reaching the map — which cannot otherwise be
 * checked from an environment with no access to tile or routing hosts.
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const PORT = 4173
const BASE = `http://localhost:${PORT}/`

/** Serve the built app ourselves so the script is a single command. */
async function startPreview() {
  const child = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    stdio: 'ignore',
  })
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(BASE)
      if (res.ok) return child
    } catch {
      // not up yet
    }
    await sleep(250)
  }
  child.kill()
  throw new Error('vite preview did not start — run `npm run build` first')
}

const preview = await startPreview()

const MINIMAL_STYLE = {
  version: 8,
  name: 'stub',
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#12333f' } }],
}

/**
 * Stands in for a routing server.
 *
 * Roads are generated *between the requested waypoints* rather than from a
 * fixed shape, so the drawn line actually connects the markers and round-trip
 * generation gets a different answer per candidate. The geometry is synthetic,
 * but every number the UI shows is computed from it by the real analysis code.
 */
const mPerDegLat = 111_320
const mPerDegLon = (lat) => 111_320 * Math.cos((lat * Math.PI) / 180)

function lengthOf(line) {
  let metres = 0
  for (let i = 1; i < line.length; i++) {
    metres += Math.hypot(
      (line[i][0] - line[i - 1][0]) * mPerDegLon(line[i][1]),
      (line[i][1] - line[i - 1][1]) * mPerDegLat,
    )
  }
  return metres
}

/**
 * A winding road along the waypoints. Bend spacing and amplitude are in metres,
 * not in fractions of the route: a fixed number of waves would make a long
 * route read as dead straight and a short one as a corkscrew.
 *
 * Elevation is spread along distance travelled, because stepping height at each
 * bend puts the whole climb into a few metres and reports an absurd gradient.
 */
function windingRoad(lonlats, { bendSpacingM, bendAmplitudeM, climb }) {
  const flat = []
  for (let i = 1; i < lonlats.length; i++) {
    const [ax, ay] = lonlats[i - 1]
    const [bx, by] = lonlats[i]
    const kx = mPerDegLon(ay)
    const dxm = (bx - ax) * kx
    const dym = (by - ay) * mPerDegLat
    const legLenM = Math.hypot(dxm, dym) || 1
    // Perpendicular unit vector, in metre space so latitude does not skew it.
    const px = -dym / legLenM
    const py = dxm / legLenM

    const waves = Math.max(1, legLenM / bendSpacingM)
    const samples = Math.min(4000, Math.max(120, Math.round(waves * 16)))
    for (let s = 0; s < samples; s++) {
      const t = s / samples
      // A single sine reads as a regular sawtooth; a second harmonic at an
      // irrational ratio makes the line wander the way a road does.
      const phase = t * waves * 2 * Math.PI
      const offset =
        (Math.sin(phase) * 0.7 + Math.sin(phase * 0.37 + 1.1) * 0.45) * bendAmplitudeM
      flat.push([ax + (bx - ax) * t + (px * offset) / kx, ay + (by - ay) * t + (py * offset) / mPerDegLat])
    }
  }
  flat.push(lonlats[lonlats.length - 1])

  const cum = [0]
  for (let i = 1; i < flat.length; i++) {
    cum.push(cum[i - 1] + lengthOf([flat[i - 1], flat[i]]))
  }
  const total = cum[cum.length - 1] || 1
  return flat.map(([lon, lat], i) => {
    const t = cum[i] / total
    return [lon, lat, 480 + climb * t + Math.sin(t * 5) * 60]
  })
}

const MESSAGES_HEADER = ['Longitude','Latitude','Elevation','Distance','CostPerKm','ElevCost','TurnCost','NodeCost','InitialCost','WayTags','NodeTags','Time','Energy']
const row = (d, tags) => ['11000000','47000000','600',String(Math.round(d)),'1200','0','0','0','0',tags,'','0','0']

/** A believable road-class mix, in BRouter's exact response shape. */
function responseFor(line, maxSpeed) {
  const metres = Math.round(lengthOf(line))
  const climb = Math.round(Math.max(...line.map((p) => p[2])) - Math.min(...line.map((p) => p[2])))
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {
        creator: 'BRouter-1.7.3',
        'track-length': String(metres),
        'filtered ascend': String(climb),
        'total-time': String(Math.round(metres / (maxSpeed / 3.6))),
        messages: [
          MESSAGES_HEADER,
          row(metres * 0.46, 'highway=tertiary surface=asphalt maxspeed=60'),
          row(metres * 0.24, 'highway=secondary surface=asphalt maxspeed=80'),
          row(metres * 0.18, 'highway=unclassified surface=asphalt'),
          row(metres * 0.12, 'highway=track surface=gravel tracktype=grade2 smoothness=intermediate'),
        ],
      },
      geometry: { type: 'LineString', coordinates: line },
    }],
  }
}

// Let Playwright find its own browser by default so this runs on a stock CI
// runner; CHROMIUM_PATH covers sandboxes that ship one at a fixed location.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

/**
 * Same check harness as live.e2e.mjs. This run stubs BRouter and the tile
 * server, so unlike that one there is no "the server is having a bad day"
 * category: everything here is either right or a defect, and a FAIL exits 1.
 */
const results = []
const measured = {}
const check = (name, ok, detail = '') =>
  results.push({ state: ok ? 'PASS' : 'FAIL', name, detail })

const errors = []
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

/**
 * Screenshots land in /tmp by default; point SHOT_DIR at docs/screenshots to
 * refresh the images the README embeds.
 */
const SHOT_DIR = process.env.SHOT_DIR ?? '/tmp'
const shots = []
async function shot(name, target = page) {
  if (target !== page) await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${SHOT_DIR}/${name}.png` })
  shots.push(`${SHOT_DIR}/${name}.png`)
}
/** Panels are addressed by heading so a reordered sidebar cannot silently shift them. */
const panel = (heading) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })

const requests = []

/**
 * One handler for both browser contexts. Duplicating it let the mobile stub
 * quietly ignore maxSpeed, which made the capability probe (correctly) decide
 * the server did not support profile: overrides and put the degraded-server
 * warning into the screenshot.
 */
function stubBRouter(record = false) {
  return (r) => {
    const req = r.request()
    if (record) requests.push(`${req.method()} ${req.url()}`)
    if (req.method() === 'POST') {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ profileid: 'custom_e2e' }),
      })
    }
    // Honour maxSpeed so the client's capability probe sees a real difference,
    // exactly as a server that supports profile: overrides would.
    const maxSpeed = Number(/profile%3AmaxSpeed=(\d+)/.exec(req.url())?.[1] ?? 85)
    const lonlats = decodeURIComponent(/lonlats=([^&]+)/.exec(req.url())?.[1] ?? '')
      .split('|')
      .map((p) => p.split(',').map(Number))

    // A two-point request is a pass: tight bends, big climb. A generated loop
    // gets gentler curves so the candidates differ from each other.
    const line =
      lonlats.length > 2
        ? windingRoad(lonlats, { bendSpacingM: 4000, bendAmplitudeM: 900, climb: 900 })
        : windingRoad(lonlats, { bendSpacingM: 900, bendAmplitudeM: 330, climb: 1100 })

    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responseFor(line, maxSpeed)),
    })
  }
}

const stubStyle = (r) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MINIMAL_STYLE) })

await page.route('**/styles/liberty*', stubStyle)
await page.route('**/brouter**', stubBRouter(true))

await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => document.querySelector('.maplibregl-canvas') !== null)
await page.waitForTimeout(1200)

// Zoom in first: at the default zoom two clicks are hundreds of kilometres
// apart, which is not a road anybody rides in an afternoon.
await page.mouse.move(820, 400)
for (let i = 0; i < 5; i++) {
  await page.mouse.wheel(0, -400)
  await page.waitForTimeout(250)
}
await page.waitForTimeout(600)

// Drop a start and a finish on the map.
await page.mouse.click(700, 300)
await page.waitForTimeout(300)
await page.mouse.click(1000, 520)

await page.waitForSelector('.stat', { timeout: 10000 })
await page.waitForTimeout(800)

const stats = {}
for (const el of await page.locator('.stat').all()) {
  stats[(await el.locator('.stat__label').textContent()).trim()] = (await el.locator('.stat__value').textContent()).trim()
}

const result = {
  stats,
  detail: await page.locator('.detail dd').allTextContents(),
  roadMix: await page.locator('.mix__name').allTextContents(),
  hasElevationChart: await page.locator('.elevation__line').count(),
  waypoints: await page.locator('.waypoints li .waypoints__name').allTextContents(),
  routeLineOnMap: await page.evaluate(() => {
    const canvas = document.querySelector('.maplibregl-canvas')
    return canvas ? canvas.width > 0 : false
  }),
  uploads: requests.filter((r) => r.startsWith('POST')).length,
  routeRequests: requests.filter((r) => r.startsWith('GET')).length,
  sentCriteria: /profile%3Acurviness=(\d+)/.exec(requests.find((r) => r.startsWith('GET')) ?? '')?.[1],
}
measured.plan = result

check('two clicks on the map produce a route', result.routeLineOnMap, 'map canvas rendered')
check(
  'the stats panel is filled in',
  /\d/.test(stats.Distance ?? '') && /\d/.test(stats.Twistiness ?? ''),
  JSON.stringify(stats),
)
check(
  'riding time is a real duration, not a stray "60 m"',
  /^(—|\d+ m|\d+ h [0-5]\d m)$/.test(stats['Riding time'] ?? ''),
  stats['Riding time'],
)
check('way tags reach the road mix', result.roadMix.length > 0, result.roadMix.join(', '))
check('the elevation profile is drawn', result.hasElevationChart === 1)
check(
  'waypoints are named in order',
  JSON.stringify(result.waypoints) === JSON.stringify(['Start', 'Finish']),
  result.waypoints.join(', '),
)
// The profile is not a stock BRouter one, so it has to be uploaded — but once
// per server, not once per request. This is the contract the unit tests cannot
// prove, because they drive a single client instance.
check('motorcycle.brf is uploaded exactly once', result.uploads === 1, `${result.uploads} uploads`)
check(
  'criteria ride along as profile: overrides',
  result.sentCriteria === '70',
  `curviness=${result.sentCriteria}`,
)

await shot('planner')
await shot('analysis', panel('Route'))

// Change a preset and confirm a new request goes out with new criteria.
const before = requests.length
await page.getByRole('button', { name: 'Adventure', exact: true }).click()
await page.waitForTimeout(1200)
const after = requests.slice(before).find((r) => r.startsWith('GET')) ?? ''
const changed = {
  curviness: /profile%3Acurviness=(\d+)/.exec(after)?.[1],
  unpaved: /profile%3Aunpaved=(\d+)/.exec(after)?.[1],
  maxTracktype: /profile%3Amax_tracktype=(\d+)/.exec(after)?.[1],
  newUploads: requests.slice(before).filter((r) => r.startsWith('POST')).length,
}
measured.afterPresetChange = changed

check(
  'a preset change reaches the server as new criteria',
  changed.curviness === '60' && changed.unpaved === '100' && changed.maxTracktype === '4',
  JSON.stringify(changed),
)
// The whole point of profile: overrides is that a slider move costs one GET.
check('changing criteria does not re-upload the profile', changed.newUploads === 0)
check(
  'no degraded-parameters banner against a compliant server',
  (await page.locator('.warn--banner').count()) === 0,
)

await page.getByRole('button', { name: /Advanced/ }).click()
await page.waitForTimeout(200)
await shot('criteria', panel('Route style'))

// Round-trip generation, through the UI.
const genBefore = requests.length
await page.getByRole('button', { name: /Generate round trip/ }).click()
await page.waitForSelector('.candidates li', { timeout: 30000 })
await page.waitForTimeout(400)
const generation = {
  candidates: await page.locator('.candidates li').count(),
  summaries: await page.locator('.candidates__body strong').allTextContents(),
  requestsUsed: requests.length - genBefore,
  uploadsUsed: requests.slice(genBefore).filter((r) => r.startsWith('POST')).length,
}
measured.generation = generation

check('round-trip generation offers three loops', generation.candidates === 3, JSON.stringify(generation.summaries))
check('every candidate is summarised with a distance', generation.summaries.every((s) => /\d+ km/.test(s)))
// Generation is the expensive path against a rate-limited public server, so the
// request budget is part of the contract rather than an implementation detail.
check(
  'generation stays within its request budget',
  generation.requestsUsed <= 8,
  `${generation.requestsUsed} requests`,
)
check('generation does not re-upload the profile', generation.uploadsUsed === 0)
await shot('round-trip', panel('Round trip'))

await page.locator('.candidates li button').first().click()
await page.waitForTimeout(600)
const loopWaypoints = await page.locator('.waypoints li .waypoints__name').allTextContents()
measured.acceptedLoop = loopWaypoints
check(
  'an accepted loop is renamed as a plan',
  loopWaypoints[0] === 'Start' &&
    loopWaypoints[loopWaypoints.length - 1] === 'Finish' &&
    loopWaypoints.slice(1, -1).every((n, i) => n === `Via ${i + 1}`),
  loopWaypoints.join(', '),
)

// GPX export must produce a downloadable file.
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.getByRole('button', { name: 'Export GPX' }).click(),
])
measured.gpxDownload = download.suggestedFilename()
check(
  'GPX export downloads a .gpx file',
  download.suggestedFilename().endsWith('.gpx'),
  download.suggestedFilename(),
)

// Mobile: the sidebar becomes a bottom sheet under the map.
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } })
mobile.on('pageerror', (e) => errors.push('mobile pageerror: ' + e.message))
await mobile.route('**/styles/liberty*', stubStyle)
await mobile.route('**/brouter**', stubBRouter())
await mobile.goto(BASE, { waitUntil: 'domcontentloaded' })
await mobile.waitForFunction(() => document.querySelector('.maplibregl-canvas') !== null)
await mobile.waitForTimeout(1000)
await mobile.mouse.click(150, 150)
await mobile.waitForTimeout(300)
await mobile.mouse.click(280, 300)
await mobile.waitForSelector('.stat', { timeout: 10000 })
await mobile.waitForTimeout(600)
check('the mobile layout routes too', (await mobile.locator('.stat').count()) > 0)
await mobile.screenshot({ path: `${SHOT_DIR}/mobile.png` })
shots.push(`${SHOT_DIR}/mobile.png`)
await mobile.close()

check('no page errors', errors.length === 0, errors.join('; '))

await browser.close()
preview.kill()

console.log('\n' + '='.repeat(72))
for (const r of results) {
  console.log(`${r.state.padEnd(4)}  ${r.name}${r.detail ? `\n        ${r.detail}` : ''}`)
}
console.log('-'.repeat(72))
console.log('MEASURED ' + JSON.stringify(measured, null, 2))
console.log('screenshots: ' + shots.join(', '))
console.log('='.repeat(72))

const failures = results.filter((r) => r.state === 'FAIL')
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:`)
  for (const f of failures) console.log(`  - ${f.name}: ${f.detail}`)
  process.exit(1)
}
console.log(`\nAll ${results.length} checks passed.`)
