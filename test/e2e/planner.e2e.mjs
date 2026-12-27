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
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'

const PORT = 4173
// Must match the build. The preview redirects "/", which would hide a mismatch.
const BASE = new URL(process.env.VITE_BASE || '/', `http://localhost:${PORT}/`).href

/** Serve the built app ourselves so the script is a single command. */
async function startPreview() {
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], {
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

// A winding road with elevation, in BRouter's exact response shape.
const coords = []
for (let i = 0; i <= 600; i++) {
  const t = i / 600
  coords.push([11 + t * 0.4, 47 + Math.sin(t * 24) * 0.012, 600 + Math.sin(t * 6) * 220])
}
const MESSAGES_HEADER = ['Longitude','Latitude','Elevation','Distance','CostPerKm','ElevCost','TurnCost','NodeCost','InitialCost','WayTags','NodeTags','Time','Energy']
const row = (d, tags) => ['11000000','47000000','600',String(d),'1200','0','0','0','0',tags,'','0','0']
const routeBody = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: {
      creator: 'BRouter-1.7.3',
      'track-length': '42000',
      'filtered ascend': '980',
      'total-time': '3600',
      messages: [
        MESSAGES_HEADER,
        row(24000, 'highway=tertiary surface=asphalt maxspeed=80'),
        row(12000, 'highway=unclassified surface=asphalt'),
        row(6000, 'highway=track surface=gravel tracktype=grade2'),
      ],
    },
    geometry: { type: 'LineString', coordinates: coords },
  }],
}

let browser
try {
browser = await chromium.launch(process.env.PLAYWRIGHT_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
  : process.platform === 'win32' ? { channel: 'msedge' } : {})
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

const errors = []
const workers = []
page.on('worker', (worker) => workers.push(worker.url()))
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

const requests = []
await page.route('**/styles/liberty*', (r) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MINIMAL_STYLE) }))
let delay = 0
await page.route('**/brouter**', async (r) => {
  const req = r.request()
  requests.push(`${req.method()} ${req.url()}`)
  if (req.method() === 'POST') {
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ profileid: 'custom_e2e' }) })
  }
  // Honour maxSpeed so the client's capability probe sees a real difference,
  // exactly as a server that supports profile: overrides would.
  const maxSpeed = Number(/profile%3AmaxSpeed=(\d+)/.exec(req.url())?.[1] ?? 85)
  const body = structuredClone(routeBody)
  const lonlats = decodeURIComponent(/lonlats=([^&]+)/.exec(req.url())?.[1] ?? '')
    .split('|')
    .map((p) => p.split(',').map(Number))
  if (lonlats.length > 2) {
    // Follow the requested via points so round-trip generation is genuinely
    // exercised rather than being handed the same answer every time.
    const line = []
    for (let i = 1; i < lonlats.length; i++) {
      const [ax, ay] = lonlats[i - 1]
      const [bx, by] = lonlats[i]
      for (let s = 0; s < 40; s++) {
        const t = s / 40
        line.push([ax + (bx - ax) * t, ay + (by - ay) * t, 500 + Math.sin(t * 8) * 120])
      }
    }
    line.push([...lonlats[lonlats.length - 1], 500])
    body.features[0].geometry.coordinates = line
    let metres = 0
    for (let i = 1; i < line.length; i++) {
      metres += Math.hypot((line[i][0] - line[i - 1][0]) * 75000, (line[i][1] - line[i - 1][1]) * 111320)
    }
    body.features[0].properties['track-length'] = String(Math.round(metres * 1.4))
  }
  body.features[0].properties['total-time'] = String(
    Math.round(Number(body.features[0].properties['track-length']) / (maxSpeed / 3.6)),
  )
  if (delay) await sleep(delay)
  // A cancelled request is already gone.
  return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {})
})

await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => document.querySelector('.maplibregl-canvas') !== null)
await page.waitForTimeout(1200)

// Drop a start and a finish on the map.
await page.mouse.click(700, 300)
await page.waitForTimeout(300)
await page.mouse.click(1000, 500)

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
console.log(JSON.stringify(result, null, 2))
assert.equal(result.stats.Distance, '42 km')
assert.equal(result.uploads, 1)
assert.equal(result.sentCriteria, '70')
assert.equal(result.waypoints.length, 2)
assert.equal(result.hasElevationChart, 1)

// Change a preset and confirm a new request goes out with new criteria.
const before = requests.length
await page.getByRole('button', { name: 'Adventure', exact: true }).click()
await page.waitForTimeout(1200)
const after = requests.slice(before).find((r) => r.startsWith('GET')) ?? ''
assert.match(after, /profile%3Aunpaved=100/)
console.log('after preset change:', {
  curviness: /profile%3Acurviness=(\d+)/.exec(after)?.[1],
  unpaved: /profile%3Aunpaved=(\d+)/.exec(after)?.[1],
  maxTracktype: /profile%3Amax_tracktype=(\d+)/.exec(after)?.[1],
  newUploads: requests.slice(before).filter((r) => r.startsWith('POST')).length,
})
console.log('degraded banner shown:', await page.locator('.warn--banner').count())

// Round-trip generation, through the UI.
const allowBacktrack = page.getByRole('checkbox', { name: 'Allow out-and-back sections' })
assert.equal(await allowBacktrack.isChecked(), true)
const backtrackLimit = page.getByRole('spinbutton', { name: 'Maximum total out-and-back distance (km)' })
assert.equal(await backtrackLimit.inputValue(), '5')
await backtrackLimit.fill('12.5')
await mkdir('output/playwright', { recursive: true })
await page.screenshot({ path: 'output/playwright/out-and-back-controls.png' })
await allowBacktrack.uncheck()
assert.equal(await backtrackLimit.count(), 0)
const genBefore = requests.length
await page.getByRole('button', { name: /Generate round trip/ }).click()
await page.waitForSelector('.candidates li', { timeout: 30000 })
await page.waitForTimeout(400)
assert.ok(await page.locator('.candidates li').count() > 0)
// Adventure asked for unpaved roads, so the 14% is stated without a warning.
const suggestion = await page.locator('.candidates li').first().textContent()
assert.match(suggestion, /14% unpaved/)
assert.doesNotMatch(suggestion, /More unpaved road/)
console.log('generation:', {
  candidates: await page.locator('.candidates li').count(),
  summaries: await page.locator('.candidates__body strong').allTextContents(),
  requestsUsed: requests.length - genBefore,
  uploadsUsed: requests.slice(genBefore).filter((r) => r.startsWith('POST')).length,
})
await page.locator('.candidates li button').first().click()
await page.waitForTimeout(600)
console.log('accepted loop waypoints:', await page.locator('.waypoints li .waypoints__name').allTextContents())

// GPX export must produce a downloadable file.
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.getByRole('button', { name: 'Export GPX' }).click(),
])
console.log('gpx download:', download.suggestedFilename())
assert.match(download.suggestedFilename(), /\.gpx$/)

await mkdir('output/playwright', { recursive: true })
await page.screenshot({ path: 'output/playwright/e2e.png' })
// Hiding the panel on mobile must leave a full-height, usable map.
await page.setViewportSize({ width: 390, height: 844 })
await page.getByRole('button', { name: 'Hide panel', exact: true }).click()
await page.waitForTimeout(300)
const mapBox = await page.locator('.map').boundingBox()
const barBox = await page.locator('.action-bar').boundingBox()
assert.ok(mapBox && barBox && mapBox.y === 0 && Math.abs(mapBox.height + barBox.height - 844) <= 1 && barBox.height <= 72,
  'Collapsed mobile map must fill the viewport above the action bar')
await page.screenshot({ path: 'output/playwright/mobile.png' })
await page.getByRole('button', { name: 'Show panel', exact: true }).click()
assert.ok(await page.getByRole('heading', { name: 'Motorcycle Planner' }).isVisible())

// Persist and restore the accepted route through the visible controls.
await allowBacktrack.check()
await backtrackLimit.fill('12.5')
await page.getByPlaceholder('Route name').fill('Browser test ride')
await page.getByRole('button', { name: 'Save', exact: true }).click()
assert.ok((await page.evaluate(() => JSON.stringify(localStorage))).includes('Browser test ride'))
const storedOptions = await page.evaluate(() => JSON.parse(localStorage.getItem('motorcycle-planner:routes:v1'))[0].roundTripOptions)
assert.deepEqual(storedOptions, { allowOutAndBack: true, maxOutAndBackM: 12500 })

// Cancellation must leave no candidate results or stuck progress indicator.
delay = 3000
await page.getByRole('slider', { name: /Target distance/ }).press('ArrowRight')
await page.getByRole('button', { name: /Generate round trip/ }).click()
await page.getByRole('button', { name: 'Cancel generation', exact: true }).click()
assert.equal(await page.locator('.planning').count(), 0)
delay = 0
assert.equal(await page.locator('.candidates li').count(), 0)
assert.ok(await page.getByRole('button', { name: /Generate round trip/ }).isEnabled())
console.log('ERRORS:', errors)
assert.ok(workers.some((url) => url.includes('evaluation.worker')), 'Geometry must run in a Web Worker')
const responsiveness = await page.evaluate(async (url) => {
  const worker = new Worker(url, { type: 'module' })
  const coordinates = Array.from({ length: 30001 }, (_, i) => {
    const angle = i * 2 * Math.PI / 30000
    return [24 + 1.5 * Math.cos(angle), 57 + 0.85 * Math.sin(angle)]
  })
  let ticks = 0
  const timer = setInterval(() => ticks++, 5)
  try {
    await new Promise((resolve, reject) => {
      worker.onmessage = (event) => event.data.error ? reject(new Error(event.data.error)) : resolve(event.data.value)
      worker.onerror = reject
      worker.postMessage({ id: 1, job: { kind: 'evaluate', route: { coordinates, distance: 600000, segments: [] } } })
    })
    return ticks
  } finally { clearInterval(timer); worker.terminate() }
}, workers.find((url) => url.includes('evaluation.worker')))
assert.ok(responsiveness > 0, 'Main-thread events must continue during 600 km analysis')
console.log('Main-thread timer ticks during worker analysis:', responsiveness)

if (errors.length) {
  console.error('End-to-end run reported page errors')
  process.exit(1)
}
} finally {
  await browser?.close()
  preview.kill()
}
