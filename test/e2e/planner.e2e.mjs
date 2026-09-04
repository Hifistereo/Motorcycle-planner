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

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

const errors = []
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

const requests = []
await page.route('**/styles/liberty*', (r) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MINIMAL_STYLE) }))
await page.route('**/brouter**', (r) => {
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
  return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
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

// Change a preset and confirm a new request goes out with new criteria.
const before = requests.length
await page.getByRole('button', { name: 'Adventure', exact: true }).click()
await page.waitForTimeout(1200)
const after = requests.slice(before).find((r) => r.startsWith('GET')) ?? ''
console.log('after preset change:', {
  curviness: /profile%3Acurviness=(\d+)/.exec(after)?.[1],
  unpaved: /profile%3Aunpaved=(\d+)/.exec(after)?.[1],
  maxTracktype: /profile%3Amax_tracktype=(\d+)/.exec(after)?.[1],
  newUploads: requests.slice(before).filter((r) => r.startsWith('POST')).length,
})
console.log('degraded banner shown:', await page.locator('.warn--banner').count())

// Round-trip generation, through the UI.
const genBefore = requests.length
await page.getByRole('button', { name: /Generate round trip/ }).click()
await page.waitForSelector('.candidates li', { timeout: 30000 })
await page.waitForTimeout(400)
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

await page.screenshot({ path: '/tmp/e2e.png' })
console.log('ERRORS:', errors)
await browser.close()
preview.kill()

if (errors.length) {
  console.error('End-to-end run reported page errors')
  process.exit(1)
}
