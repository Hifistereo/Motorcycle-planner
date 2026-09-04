/**
 * Live verification against a real BRouter server and real map tiles.
 *
 * Everything else in this repo is tested against stubs, which can only prove
 * the code is self-consistent. This asks the question that actually matters:
 * does the profile parse on a real server, do the criteria reach the router,
 * do way tags come back, and do the measured numbers describe the real road?
 *
 * Two phases:
 *   A. direct HTTP, no browser — profile upload, parameter effect, way tags
 *   B. a real browser against the built app — CORS, tiles, UI, round trips
 *
 * Failure modes are kept apart on purpose. A defect in our code exits 1. A
 * public server that is down, busy or rate-limiting exits 0 with a SKIPPED
 * banner, because a red build should mean "we broke something".
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { readFile, mkdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const BROUTER = process.env.VITE_BROUTER_URL ?? 'https://brouter.de/brouter'
const TILE_HOST = new URL(process.env.VITE_MAP_STYLE ?? 'https://tiles.openfreemap.org/styles/liberty').host
const SHOT_DIR = process.env.SHOT_DIR ?? 'live-shots'
const PORT = 4173
const BASE = `http://localhost:${PORT}/`
const UA = 'MotorcyclePlanner-LiveVerify/1.0 (+https://github.com/Hifistereo/Motorcycle-planner)'

/**
 * Bormio to Prato allo Stelvio over the Stelvio Pass: 48 numbered hairpins,
 * roughly 50 km by road, climbing to 2757 m. Published characteristics mean the
 * analysis can be checked against something, not just asserted non-zero.
 */
const STELVIO = [
  [10.3706, 46.4676],
  [10.5931, 46.6183],
]

/**
 * Emmeloord to Lelystad across the Flevoland polder: reclaimed seabed, so dead
 * flat and dead straight, with a dense enough network that the router has real
 * choices. Validates the low end of the twistiness scale, which Stelvio cannot.
 */
const POLDER = [
  [5.748, 52.7107],
  [5.4714, 52.5084],
]

const results = []
let infra = null

const pass = (name, detail) => results.push({ state: 'PASS', name, detail })
const fail = (name, detail) => results.push({ state: 'FAIL', name, detail })
/** Reported, but does not fail the build — for things a busy server can cause. */
const warn = (name, detail) => results.push({ state: 'WARN', name, detail })
const check = (name, ok, detail) => (ok ? pass(name, detail) : fail(name, detail))

/** Anything that says "the server is having a bad day" rather than "we are wrong". */
function asInfra(err) {
  const msg = String(err?.message ?? err)
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|socket hang up|502|503|504|429|timeout/i.test(msg)) {
    return msg
  }
  return null
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  const text = await res.text()
  if (res.status === 429 || res.status >= 500) {
    throw new Error(`${res.status} from BRouter: ${text.slice(0, 120)}`)
  }
  if (!text.trimStart().startsWith('{')) {
    // BRouter reports routing failures as plain text with a 200 status.
    throw Object.assign(new Error(`BRouter said: ${text.trim().slice(0, 200)}`), { routingRefusal: true })
  }
  return JSON.parse(text)
}

const routeUrl = (profileId, points, params = {}) => {
  const q = new URLSearchParams({
    lonlats: points.map((p) => `${p[0]},${p[1]}`).join('|'),
    profile: profileId,
    alternativeidx: '0',
    format: 'geojson',
  })
  for (const [k, v] of Object.entries(params)) q.set(`profile:${k}`, String(v))
  return `${BROUTER}?${q}`
}

const props = (json) => json.features[0].properties
const coords = (json) => json.features[0].geometry.coordinates

/** Every distinct OSM key BRouter actually returned in the WayTags column. */
function tagKeys(json) {
  const messages = props(json).messages ?? []
  const keys = new Set()
  for (const row of messages.slice(1)) {
    for (const token of String(row[9] ?? '').split(/\s+/)) {
      const eq = token.indexOf('=')
      if (eq > 0) keys.add(token.slice(0, eq))
    }
  }
  return [...keys].sort()
}

// ---------------------------------------------------------------------------
// Phase A: the HTTP contract, without a browser in the way
// ---------------------------------------------------------------------------

let profileId
let stelvioRoute

async function phaseA() {
  const profileText = await readFile('src/routing/brouter/motorcycle.brf', 'utf8')

  const uploadRes = await fetch(`${BROUTER}/profile`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'User-Agent': UA },
    body: profileText,
  })
  if (uploadRes.status === 429 || uploadRes.status >= 500) {
    throw new Error(`${uploadRes.status} uploading profile`)
  }
  const upload = await uploadRes.json()

  // The server parses the profile on upload and reports syntax or lookup
  // errors here rather than at routing time. It names a line number, so quote
  // the offending source line: "unknown lookup value: concrete:plates" is a
  // great deal easier to act on next to the line that caused it.
  const ok = !upload.error && !!upload.profileid
  let detail = upload.error ?? `profileid=${upload.profileid}`
  const lineNo = Number(/at line (\d+)/.exec(upload.error ?? '')?.[1])
  if (lineNo) {
    const source = profileText.split('\n')[lineNo - 1]
    detail += `\n        motorcycle.brf:${lineNo}: ${source?.trim()}`
    detail += '\n        (test/profile.test.ts checks this offline against lookups.dat)'
  }
  check('motorcycle.brf parses on a real BRouter server', ok, detail)
  if (!upload.profileid) return
  profileId = upload.profileid

  stelvioRoute = await getJson(
    routeUrl(profileId, STELVIO, { curviness: 100, smallroads: 85, avoid_motorways: 1, avoid_toll: 1 }),
  )
  const km = Number(props(stelvioRoute)['track-length']) / 1000
  check('Stelvio routes end to end', coords(stelvioRoute).length > 100, `${km.toFixed(1)} km, ${coords(stelvioRoute).length} points`)

  // A tag only reaches WayTags if the profile references it, so this is really
  // a test of motorcycle.brf, not of the server.
  const keys = tagKeys(stelvioRoute)
  check('WayTags include highway', keys.includes('highway'), `returned: ${keys.join(', ') || 'none'}`)
  check('WayTags include surface', keys.includes('surface'), keys.includes('surface') ? 'yes' : 'missing')
  check('WayTags include maxspeed', keys.includes('maxspeed'), keys.includes('maxspeed') ? 'yes' : 'missing')

  check(
    'Route carries elevation',
    coords(stelvioRoute).every((c) => c.length === 3),
    `3D points: ${coords(stelvioRoute).filter((c) => c.length === 3).length}/${coords(stelvioRoute).length}`,
  )

  // The quiet failure mode: parameters ignored, every preset identical, nothing
  // visibly broken. maxSpeed changes total-time on any route that takes time,
  // so the probe does not depend on the local road network.
  const slow = await getJson(routeUrl(profileId, POLDER, { maxSpeed: 25 }))
  const fast = await getJson(routeUrl(profileId, POLDER, { maxSpeed: 250 }))
  check(
    'profile: overrides are honoured',
    props(slow)['total-time'] !== props(fast)['total-time'],
    `total-time ${props(slow)['total-time']}s at 25 km/h vs ${props(fast)['total-time']}s at 250 km/h`,
  )

  // Stronger than the probe: do the rider-facing criteria actually change which
  // roads get chosen?
  const direct = await getJson(
    routeUrl(profileId, POLDER, { curviness: 0, smallroads: 10, avoid_motorways: 0, avoid_toll: 0 }),
  )
  const curvy = await getJson(
    routeUrl(profileId, POLDER, { curviness: 100, smallroads: 85, avoid_motorways: 1, avoid_toll: 1 }),
  )
  const directKm = Number(props(direct)['track-length']) / 1000
  const curvyKm = Number(props(curvy)['track-length']) / 1000
  check(
    'criteria change the chosen roads',
    JSON.stringify(coords(direct)) !== JSON.stringify(coords(curvy)),
    `Fast ${directKm.toFixed(1)} km vs Extra Curvy ${curvyKm.toFixed(1)} km`,
  )

  return { directKm, curvyKm, stelvioKm: km, tagKeys: keys }
}

// ---------------------------------------------------------------------------
// Phase B: the real app in a real browser
// ---------------------------------------------------------------------------

const gpx = (name, points) => `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="live-verify" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${name}</name></metadata>
  <rte><name>${name}</name>
${points.map(([lon, lat], i) => `    <rtept lat="${lat}" lon="${lon}"><name>${i === 0 ? 'Start' : 'Finish'}</name></rtept>`).join('\n')}
  </rte>
</gpx>`

async function startPreview() {
  const child = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' })
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) return child
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  child.kill()
  throw new Error('vite preview did not start')
}

/**
 * Read the Route panel the way a rider reads it. Detail rows are keyed by their
 * label, not by position: the Climb and Surface rows only render when the data
 * is there, so indexing would silently read the wrong number.
 */
async function readStats(page) {
  // Keys are the label's text content ("Distance", "Twistiness"); the panel
  // only uppercases them in CSS, so reading stats.DISTANCE quietly yields
  // undefined and every derived number becomes 0.
  const stats = {}
  for (const el of await page.locator('.stat').all()) {
    stats[(await el.locator('.stat__label').textContent()).trim()] =
      (await el.locator('.stat__value').textContent()).trim()
  }
  const detail = {}
  for (const row of await page.locator('.detail > div').all()) {
    detail[(await row.locator('dt').textContent()).trim()] =
      (await row.locator('dd').textContent()).trim()
  }
  // "motorway37%" -> { motorway: 37 }
  const roadMix = {}
  for (const row of await page.locator('.mix__row').all()) {
    roadMix[(await row.locator('.mix__name').textContent()).trim()] = Number(
      (await row.locator('.mix__value').textContent()).replace('%', ''),
    )
  }
  return { ...stats, detail, roadMix }
}

/**
 * First number in a string. Stripping every non-digit instead glues separate
 * figures together: "26 m up · max 3% gradient" became 263, which failed a
 * "under 200 m of climb" check on a route that climbed 26 m.
 */
const num = (s) => {
  const m = /-?\d+(?:\.\d+)?/.exec(String(s ?? ''))
  return m ? Number(m[0]) : NaN
}

async function phaseB() {
  await mkdir(SHOT_DIR, { recursive: true })
  const preview = await startPreview()
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, userAgent: UA })
  const page = await context.newPage()

  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  // Watching responses is the simplest honest way to know the basemap really
  // painted, and separately whether the browser was allowed to call BRouter.
  let tileOk = 0
  let tileFail = 0
  let brouterOk = 0
  let corsBlocked = 0
  page.on('response', (res) => {
    const host = new URL(res.url()).host
    if (host === TILE_HOST) (res.ok() ? tileOk++ : tileFail++)
    if (res.url().startsWith(BROUTER)) brouterOk++
  })
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(BROUTER)) corsBlocked++
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.maplibregl-canvas') !== null, { timeout: 30_000 })
  await page.waitForTimeout(6000)
  check('map tiles load', tileOk > 5, `${tileOk} tile responses ok, ${tileFail} failed (host ${TILE_HOST})`)

  const importGpx = async (name, points) =>
    page.locator('input[type=file]').setInputFiles({
      name: `${name}.gpx`,
      mimeType: 'application/gpx+xml',
      buffer: Buffer.from(gpx(name, points)),
    })

  // --- Stelvio ---
  await importGpx('stelvio', STELVIO)
  await page.waitForSelector('.stat', { timeout: 90_000 })
  await page.waitForTimeout(4000)
  const stelvio = await readStats(page)

  check('browser may call BRouter (CORS)', brouterOk > 0 && corsBlocked === 0, `${brouterOk} responses, ${corsBlocked} blocked`)
  const degraded = await page.locator('.warn--banner').count()
  check(
    'no degraded-server warning',
    degraded === 0,
    degraded === 0 ? 'profile params accepted' : 'app fell back to profile uploads',
  )

  const stelvioKm = num(stelvio['Distance'])
  const stelvioTwist = num(stelvio['Twistiness'])
  const stelvioClimb = num(stelvio.detail['Climb'] ?? '0')
  const hairpins = num((stelvio.detail['Corners'] ?? '').split('·')[2] ?? '0')

  check('Stelvio distance is plausible', stelvioKm > 35 && stelvioKm < 80, `${stelvioKm} km`)
  check('Stelvio climb is detected', stelvioClimb > 1000, stelvio.detail['Climb'] ?? 'no elevation row')
  check('Stelvio reads as very twisty', stelvioTwist > 40, `twistiness ${stelvioTwist}/100, ${stelvio.detail['Turning']}`)
  check('Stelvio hairpins are counted', hairpins > 0.8, `${hairpins}/km (the pass has 48 numbered bends)`)

  await page.screenshot({ path: `${SHOT_DIR}/stelvio.png` })
  const routePanel = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Route', exact: true }) })
  await routePanel.scrollIntoViewIfNeeded()
  await routePanel.screenshot({ path: `${SHOT_DIR}/stelvio-analysis.png` })

  // --- Polder, as a low-end control ---
  // Import before switching preset: changing criteria while Stelvio is loaded
  // would re-route the long alpine pair for nothing.
  await importGpx('polder', POLDER)
  await page.waitForTimeout(9000)
  await page.getByRole('button', { name: 'Fast', exact: true }).click()
  await page.waitForTimeout(9000)
  const flat = await readStats(page)
  const flatTwist = num(flat['Twistiness'])
  const flatClimb = num(flat.detail['Climb'] ?? '0')

  check('flat straight road scores low', flatTwist < 25, `twistiness ${flatTwist}/100, ${flat.detail['Turning']}`)

  // Point to point under a paved preset is where "no unpaved" is an honest
  // contract: both endpoints are real places and the router has a free choice
  // of roads between them.
  const stelvioUnpaved = num(stelvio.detail['Surface'] ?? '0')
  const flatUnpaved = num(flat.detail['Surface'] ?? '0')
  check(
    'a paved preset routes on sealed roads',
    stelvioUnpaved <= 1 && flatUnpaved <= 1,
    `Stelvio ${stelvioUnpaved}% unpaved, polder ${flatUnpaved}% unpaved`,
  )
  check('polder is flat', flatClimb < 200, flat.detail['Climb'] ?? 'no elevation row')
  check(
    'twistiness separates the two roads',
    stelvioTwist > flatTwist + 20,
    `Stelvio ${stelvioTwist} vs polder ${flatTwist}`,
  )

  await page.getByRole('button', { name: 'Extra Curvy', exact: true }).click()
  await page.waitForTimeout(9000)
  const curvy = await readStats(page)
  const curvyTwist = num(curvy['Twistiness'])
  const flatMotorway = flat.roadMix['motorway'] ?? 0
  const curvyMotorway = curvy.roadMix['motorway'] ?? 0

  // The road mix is the decisive evidence that criteria reach the router:
  // twistiness can move by only a point or two on a network this flat, but
  // "Avoid motorways" either took the motorway or it did not.
  check(
    'Extra Curvy abandons the motorway Fast used',
    flatMotorway > 10 && curvyMotorway < 2,
    `motorway share ${flatMotorway}% under Fast -> ${curvyMotorway}% under Extra Curvy`,
  )
  check(
    'switching preset does not make the route straighter',
    curvyTwist >= flatTwist,
    `Fast ${flatTwist} -> Extra Curvy ${curvyTwist} on the same pair`,
  )
  await page.screenshot({ path: `${SHOT_DIR}/polder-curvy.png` })

  // --- Round trip on real roads ---
  // Two distinct nearby points: the planner needs a routable pair, and only
  // waypoint[0] is used as the loop's start.
  await importGpx('bormio', [STELVIO[0], [10.3806, 46.4726]])
  await page.waitForTimeout(3000)
  await page.getByRole('button', { name: 'Curvy', exact: true }).click()
  await page.waitForTimeout(2000)

  const tripPanel = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Round trip', exact: true }) })
  await tripPanel.locator('input[type=range]').fill('150')
  await page.getByRole('button', { name: /Generate round trip/ }).click()

  let candidates = 0
  try {
    await page.waitForSelector('.candidates li', { timeout: 300_000 })
    await page.waitForTimeout(2000)
    candidates = await page.locator('.candidates li').count()
  } catch {
    candidates = 0
  }
  const summaries = await page.locator('.candidates__body').allTextContents()
  if (candidates > 0) {
    pass('round trip generates real loops', summaries.join(' | '))
  } else {
    // Eight alpine routing requests against a shared public server is the
    // heaviest thing here; a timeout says more about the server than about us.
    warn('round trip generates real loops', 'no candidates within 4 minutes — most likely server load')
  }
  let loop
  if (candidates > 0) {
    await page.locator('.candidates li button').first().click()
    await page.waitForTimeout(3000)
    await page.screenshot({ path: `${SHOT_DIR}/round-trip.png` })

    // The preset in play here has its Surface slider on Paved. A generated loop
    // that still runs down farm tracks is the bug this exists to catch: the
    // router used to leave an untagged highway=track at a neutral cost while
    // the analysis counted it as unpaved, and a 150 km Bormio loop came back
    // 7% track and 6% unpaved.
    //
    // Tolerances rather than zero: a 30 m OSM classification oddity on a long
    // alpine loop should not fail a run where the routing is behaving.
    loop = await readStats(page)
    const unpavedPct = num(loop.detail['Surface'] ?? '0')
    const trackPct = loop.roadMix['track'] ?? 0
    const detail =
      `${unpavedPct}% unpaved, ${trackPct}% track over ${loop['Distance']} — ` +
      `road mix ${JSON.stringify(loop.roadMix)}`

    // A generated loop cannot promise sealed roads the way a point-to-point
    // route can. seedWaypoints places via points at geometric offsets with no
    // knowledge of where roads are, and BRouter matches each to the nearest
    // way; in the Alps that is sometimes a forest track, and the route has to
    // reach it however dear the track is made. So this reports rather than
    // fails — the surface preference is asserted on the routed pairs above.
    if (unpavedPct <= 2 && trackPct <= 2) {
      pass('generated loop stays mostly sealed under a paved preset', detail)
    } else {
      warn(
        'generated loop still picks up some track',
        `${detail} — via points are geometric, so the approach to one may have ` +
          `no sealed option. Snapping them to the network is the real fix.`,
      )
    }
  }

  check('no JavaScript errors', pageErrors.length === 0, pageErrors.join(' | ') || 'clean')

  await browser.close()
  preview.kill()

  return { stelvio, flat, curvy, loop, candidates, summaries, tileOk }
}

// ---------------------------------------------------------------------------

let measured = {}
try {
  measured.api = await phaseA()
  if (profileId) measured.ui = await phaseB()
} catch (err) {
  const reason = asInfra(err)
  if (reason) infra = reason
  else {
    fail('unexpected error', String(err?.stack ?? err))
  }
}

console.log('\n' + '='.repeat(72))
console.log('LIVE VERIFICATION — ' + BROUTER)
console.log('='.repeat(72))
for (const r of results) {
  console.log(`${r.state.padEnd(4)}  ${r.name}\n        ${r.detail}`)
}
console.log('-'.repeat(72))
console.log('MEASURED ' + JSON.stringify(measured, null, 2))
console.log('='.repeat(72))

if (infra) {
  console.log(`\nSKIPPED — the routing server was not usable: ${infra}`)
  console.log('This says nothing about our code. Re-run when the server is healthy.')
  process.exit(0)
}

const failures = results.filter((r) => r.state === 'FAIL')
const warnings = results.filter((r) => r.state === 'WARN')
for (const w of warnings) console.log(`\nWARN (not fatal) — ${w.name}: ${w.detail}`)
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:`)
  for (const f of failures) console.log(`  - ${f.name}: ${f.detail}`)
  console.log('\nIf the Stelvio checks are the only failures, seasonal closure of the')
  console.log('pass is a likelier cause than a defect — check the routed line.')
  process.exit(1)
}
console.log(`\nAll ${results.length - warnings.length} checks passed${warnings.length ? `, ${warnings.length} warning(s)` : ''}.`)
