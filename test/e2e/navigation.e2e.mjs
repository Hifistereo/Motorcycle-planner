/**
 * Riding a planned route in the built app: simulated positions, with the
 * routing server, map style, speech and wake lock stubbed.
 *
 *   npm run build && node test/e2e/navigation.e2e.mjs
 *
 * Takes the same settings as mobile.e2e.mjs, on port 4175 by default. This is
 * browser emulation: real GPS, real voices, helmet headsets, screen locking and
 * battery use can only be checked on a phone.
 */
import { chromium, webkit } from 'playwright'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const ENGINE = process.env.E2E_BROWSER || 'chromium'
const PORT = Number(process.env.E2E_NAV_PORT || 4175)
const BASE = new URL(process.env.VITE_BASE || '/', `http://localhost:${PORT}/`).href
const SHOTS = process.env.E2E_SHOTS
const PHONE = { width: 390, height: 844 }
const VIEWS = [{ width: 360, height: 640 }, PHONE, { width: 640, height: 360 }, { width: 844, height: 390 }]

const checks = []
const only = process.env.E2E_ONLY
const check = (name, fn) => { if (!only || name.includes(only)) checks.push({ name, fn }) }

// --- the pretend world --------------------------------------------------------

const style = (colour) => ({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': colour } }] })
const LAT = 111_195
const LON = LAT * Math.cos((57 * Math.PI) / 180)
/** Metres east and north of a fixed place. */
const at = (east, north) => [24.5 + east / LON, 57 + north / LAT]
const metres = (a, b) => Math.hypot((b[0] - a[0]) * LON, (b[1] - a[1]) * LAT)
/** Points every 25 m along straight lines between the corners. */
const path = (...corners) => corners.slice(1).reduce((out, to, i) => {
  const from = corners[i]
  const n = Math.max(1, Math.round(metres(from, to) / 25))
  for (let s = 1; s <= n; s++) out.push([from[0] + ((to[0] - from[0]) * s) / n, from[1] + ((to[1] - from[1]) * s) / n])
  return out
}, [corners[0]])

/** Roads run north-south and east-west: first north, then east, between any two points. */
function answer(url, { hints = true } = {}) {
  const points = url.searchParams.get('lonlats').split('|').map((p) => p.split(',').map(Number))
  const corners = [points[0]]
  for (const [lon, lat] of points.slice(1)) {
    const last = corners[corners.length - 1]
    if (metres(last, [last[0], lat]) > 1) corners.push([last[0], lat])
    if (metres([last[0], lat], [lon, lat]) > 1) corners.push([lon, lat])
  }
  const coordinates = []
  const voicehints = []
  corners.slice(1).forEach((to, i) => {
    const leg = path(corners[i], to)
    if (i > 0) {
      const before = corners[i - 1]
      const here = corners[i]
      const cross = (here[0] - before[0]) * (to[1] - here[1]) - (here[1] - before[1]) * (to[0] - here[0])
      const straight = (here[0] - before[0]) * (to[0] - here[0]) + (here[1] - before[1]) * (to[1] - here[1])
      if (Math.abs(cross) > 1e-9) voicehints.push([coordinates.length - 1, cross > 0 ? 2 : 5, 0, 0, 90])
      else if (straight < 0) voicehints.push([coordinates.length - 1, 15, 0, 0, 180])
    }
    coordinates.push(...leg.slice(i ? 1 : 0).map(([lon, lat]) => [lon, lat, 20]))
  })
  let along = 0
  const speed = Number(url.searchParams.get('profile:maxSpeed') ?? 72) / 3.6
  const times = coordinates.map((c, i) => (along += i ? metres(coordinates[i - 1], c) : 0) / speed)
  return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates },
    properties: { 'track-length': String(Math.round(along)), 'total-time': String(Math.round(along / speed)), 'filtered ascend': '0',
      ...(hints ? { voicehints, times } : {}) } }] }
}

/**
 * A recorded answer, slower at a low speed limit as from the real server. With
 * the same time for every limit the app takes the server for one that ignores
 * the rider's settings, and calculates the route a second time.
 */
function recorded(fixture, url) {
  if (url.searchParams.get('profile:maxSpeed') !== '25') return fixture
  const [feature] = fixture.features
  const { properties } = feature
  return { ...fixture, features: [{ ...feature, properties: { ...properties, 'total-time': String(Number(properties['total-time']) * 2) } }] }
}

/** Runs in the page before the app: a phone whose sensors the test controls. */
function phone({ voice, storage }) {
  const world = (window.world = { watchers: new Map(), locks: 0, asked: 0, said: [], denied: false, clears: 0, position: undefined })
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    watchPosition(ok, fail) {
      const id = ++world.asked
      if (world.denied) { setTimeout(() => fail({ code: 1 }), 0); return id }
      world.watchers.set(id, ok)
      return id
    },
    clearWatch: (id) => world.watchers.delete(id),
    getCurrentPosition: () => {},
  } })
  world.move = (lon, lat, extra = {}) => {
    const fix = { timestamp: Date.now(), coords: { longitude: lon, latitude: lat, accuracy: 6, speed: 20, heading: null, ...extra } }
    for (const ok of world.watchers.values()) ok(fix)
  }
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
    world.locks++
    const listeners = []
    let held = true
    const release = async () => { if (held) { held = false; world.locks--; listeners.forEach((l) => l()) } }
    world.dropLock = release
    return { addEventListener: (_type, l) => listeners.push(l), release }
  } } })
  world.setVisible = (visible) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' })
    if (!visible) void world.dropLock?.()
    document.dispatchEvent(new Event('visibilitychange'))
  }
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: voice === 'none' ? undefined : {
    getVoices: () => [{ lang: 'en-GB', localService: true, default: true }], paused: false, resume() {},
    speak(u) {
      if (voice === 'broken') { setTimeout(() => u.onerror?.({ error: 'synthesis-failed' }), 5); return }
      world.said.push(u.text)
      this.timers = [setTimeout(() => u.onstart?.(), 2), setTimeout(() => u.onend?.(), 30)]
    },
    cancel() { world.clears++; this.timers?.forEach(clearTimeout) },
  } })
  if (storage === 'no-indexeddb') Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new Error('blocked') } })
  if (storage === 'none') {
    Object.defineProperty(window, 'indexedDB', { configurable: true, get() { throw new Error('blocked') } })
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
  }
}

const preview = await startPreview()
const browser = await { chromium, webkit }[ENGINE].launch(
  ENGINE === 'chromium' && process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {})

async function startPreview() {
  const args = ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort']
  if (process.env.E2E_OUT_DIR) args.push('--outDir', process.env.E2E_OUT_DIR)
  const child = spawn(process.execPath, args, { stdio: 'ignore' })
  for (let i = 0; i < 60; i++) {
    if ((await fetch(BASE).catch(() => undefined))?.ok) return child
    if (child.exitCode !== null) break
    await sleep(100)
  }
  child.kill()
  throw new Error(`vite preview did not serve ${BASE}. Build with the same VITE_BASE first.`)
}

/** 2 km east, left, 1 km north, right, 2 km east, with a stop at the first corner. */
const STOPS = [at(0, 0), at(2000, 0), at(4000, 1000)]
const draft = (stops, roles = []) => JSON.stringify({
  waypoints: stops.map(([lon, lat], i) => ({ lon, lat, name: ['Home', 'Bakery', 'Lake'][i] ?? `P${i}`, ...(roles[i] ? { role: roles[i] } : {}) })),
  criteria: { curviness: 70, smallRoads: 65, unpaved: 0, difficulty: 2, avoidMotorways: true, avoidTolls: true, avoidFerries: false, avoidUrban: true },
  roundTripOptions: { allowOutAndBack: false, maxOutAndBackM: 5000 }, targetDistanceM: 200000, direction: 'any',
})

async function open({ voice = 'working', storage, plan = draft(STOPS), viewport = PHONE, hints, fixture, native = false } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    ...(native ? { permissions: ['geolocation'], geolocation: { longitude: STOPS[0][0], latitude: STOPS[0][1], accuracy: 6 } } : {}) })
  if (!native) await context.addInitScript(phone, { voice, storage })
  if (plan) await context.addInitScript((d) => {
    try { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('motorcycle-planner:draft:v1', d) } } catch { /* blocked */ }
  }, plan)
  const page = await context.newPage()
  const seen = { gets: [], errors: [], delay: 0, answeredAt: 0, waiting: 0 }
  page.on('pageerror', (e) => seen.errors.push(e.message))
  await page.route('**/styles/liberty*', (r) => r.fulfill({ json: style('#dfe7dd') }))
  await page.route('**/styles/dark*', (r) => r.fulfill({ json: style('#1b2430') }))
  await page.route('**/brouter**', async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ json: { profileid: 'custom_nav' } })
    const url = new URL(r.request().url())
    seen.gets.push(url)
    seen.waiting++
    if (seen.delay) await sleep(seen.delay)
    await r.fulfill({ json: fixture ? recorded(fixture, url) : answer(url, { hints }) }).catch(() => {})
    seen.waiting--
    seen.answeredAt = Date.now()
  })
  await page.goto(BASE, { waitUntil: 'load' })
  const app = { context, page, seen, close: async () => { assert.deepEqual(seen.errors, []); await context.close() } }
  return app
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const panel = (page) => page.locator('.ride__panel')
const said = (page) => page.evaluate(() => window.world.said)
const chips = (page) => page.locator('.ride__status li').allTextContents()
const figure = (page, label) => page.locator('.ride__figures div', { has: page.getByText(label, { exact: true }) }).locator('dd').textContent()
const running = (page) => page.evaluate(() => ({ watchers: window.world.watchers.size, locks: window.world.locks }))
const shoot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${ENGINE}-ride-${name}.png` }) }
/** What is really painted: a map can be in its place and still not be drawn. The whole view, as a clip repaints it. */
async function colourAt(page, x, y) {
  const shot = (await page.screenshot({ scale: 'css' })).toString('base64')
  return page.evaluate(async ([data, px, py]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return [...context.getImageData(px, py, 1, 1).data].slice(0, 3)
  }, [shot, x, y])
}
async function eventually(assertion, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    try { return await assertion() } catch (err) { if (Date.now() > end) throw err }
    await sleep(50)
  }
}
const shows = (page, text) => eventually(async () => assert.match(await panel(page).innerText(), text))

/** The route is there and the server check that follows the first one is done: nothing is asked any more. */
async function planned({ page, seen }) {
  await button(page, 'Start navigation').first().waitFor({ timeout: 10_000 })
  await eventually(async () => { assert.equal(await button(page, 'Start navigation').first().isEnabled(), true); assert.ok(seen.gets.length >= 1)
    assert.ok(!seen.waiting && Date.now() - seen.answeredAt > 400, 'the server is still being asked') })
}
async function start(app) {
  await planned(app)
  await button(app.page, 'Start navigation').first().click()
  await button(app.page, 'Start').click()
  await panel(app.page).waitFor()
  await app.page.waitForTimeout(250)
  app.seen.gets.length = 0
}
/** Ride along a line, much faster than in life; each step is one position. */
async function ride({ page }, line, { pause = 25, extra } = {}) {
  for (const [lon, lat] of line) {
    await page.evaluate(([x, y, e]) => window.world.move(x, y, e), [lon, lat, extra ?? {}])
    await sleep(pause)
  }
}
/** Stay on the spot for as long as leaving the route takes to be believed. */
async function linger(app, [lon, lat], ms = 4500) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    await app.page.evaluate(([x, y]) => window.world.move(x, y), [lon, lat])
  }
}

// --- riding ----------------------------------------------------------------------

check('a whole ride: test voice, start, turns, stop, arrival, nothing left running', async () => {
  const app = await open()
  const { page } = app
  await planned(app)
  await button(page, 'Start navigation').first().click()
  await button(page, 'Test voice').click()
  await eventually(async () => assert.match((await said(page)).join('|'), /Voice test/))
  await page.getByText('The phone is speaking.', { exact: false }).waitFor()
  await shoot(page, 'setup')
  await button(page, 'Start').click()
  await shows(page, /Waiting for GPS/)
  await ride(app, path(STOPS[0], at(1700, 0)))
  await shows(page, /300 m\s+Turn left/)
  assert.deepEqual(await running(page), { watchers: 1, locks: 1 })
  assert.match(await page.locator('.ride__stop').innerText(), /Bakery/)
  await page.waitForTimeout(1100)
  await shoot(page, 'turn')
  await ride(app, path(at(1700, 0), at(2000, 0), at(2000, 1000), at(3000, 1000)))
  await shows(page, /1\.\d km|\d+ m/)
  assert.match(await figure(page, 'To go'), /^(1\.0 km|\d+ m)$/)
  await ride(app, path(at(3000, 1000), STOPS[2]))
  await shows(page, /You have arrived/)
  const spoken = await said(page)
  for (const text of ['Turn left', 'Turn right', 'You have arrived.']) assert.ok(spoken.some((s) => s.startsWith(text)), `${text} in ${spoken}`)
  assert.equal(spoken.filter((s) => s === 'Turn right').length, 1)
  assert.deepEqual(await running(page), { watchers: 0, locks: 0 })
  assert.deepEqual(app.seen.gets.filter((u) => u.searchParams.has('heading')), [], 'no road back was needed')
  await shoot(page, 'arrived')
  await button(page, 'Close').click()
  await button(page, 'Start navigation').first().waitFor()
  await page.reload()
  await planned(app)
  assert.equal(await page.getByText('unfinished ride').count(), 0, 'a finished ride is not offered again')
  await app.close()
})

check('leaving the route: no arrow without a road, then a road back, then the route again', async () => {
  const app = await open({ plan: draft(STOPS, [undefined, 'shaping']) })
  const { page, seen } = app
  await start(app)
  await ride(app, path(STOPS[0], at(2150, 0)))
  seen.delay = 2500
  await linger(app, at(2150, 0))
  await shows(page, /Off the planned route/)
  await shows(page, /straight line, not by road/)
  assert.equal(await panel(page).locator('.turn-icon').count(), 0)
  await shoot(page, 'off-route')
  await eventually(async () => assert.equal(await page.locator('.ride').getAttribute('data-phase'), 'returning'))
  assert.ok(seen.gets.length >= 1 && seen.gets.length <= 3, `${seen.gets.length} requests`)
  const [first] = seen.gets
  assert.equal(first.searchParams.get('timode'), '2')
  await shoot(page, 'way-back')
  // North, then across to the route: the only road the pretend server knows.
  const target = first.searchParams.get('lonlats').split('|')[1].split(',').map(Number)
  await ride(app, path(at(2150, 0), [at(2150, 0)[0], target[1]], target))
  await ride(app, path(target, [target[0], at(0, 1000)[1]], STOPS[2]))
  await shows(page, /You have arrived/)
  assert.ok((await said(page)).includes('You have left the route.'))
  await app.close()
})

check('no connection: the ride goes on, and a road back is not asked for', async () => {
  const app = await open()
  const { page, context, seen } = app
  await start(app)
  await ride(app, path(STOPS[0], at(500, 0)))
  await context.setOffline(true)
  await eventually(async () => assert.ok((await chips(page)).includes('Offline')))
  await ride(app, path(at(500, 0), at(1800, 0)))
  await shows(page, /Turn left/)
  await ride(app, path(at(1800, 0), at(2000, 0), at(2000, 300), at(2200, 300)))
  await linger(app, at(2200, 300))
  await shows(page, /No connection, so no road/)
  assert.equal(seen.gets.length, 0)
  await context.setOffline(false)
  await linger(app, at(2200, 300), 1500)
  await eventually(() => assert.ok(seen.gets.length > 0))
  await app.close()
})

check('away from the start: a suggestion first, then a road to the route ahead, and the start only if asked for', async () => {
  const app = await open({ plan: draft([at(0, 0), at(12000, 0)]) })
  const { page, seen } = app
  await start(app)
  seen.delay = 1500
  const pin = page.locator('.join')
  // Beside the route already, and riding its way.
  await ride(app, [0, 10, 20, 30, 40].map((m) => at(1500 + m, 900)), { pause: 60, extra: { heading: 90 } })
  await shows(page, /Not on the route yet/)
  await shows(page, /Suggested join is .* in a straight line, not by road/)
  assert.equal(await pin.getAttribute('data-status'), 'suggested')
  assert.equal(await pin.innerText(), 'Suggested join')
  assert.equal(await panel(page).locator('.turn-icon').count(), 0)
  assert.deepEqual(await said(page), ['Ride started. Ride safely.'], 'a guess is not read out')
  await page.waitForTimeout(400)
  const inMap = async () => {
    const [box, map] = [await pin.boundingBox(), await page.locator('.ride__map').boundingBox()]
    assert.ok(box.x >= map.x && box.x + box.width <= map.x + map.width && box.y + box.height <= map.y + map.height && box.y >= map.y, 'the pin is not on the map')
  }
  await eventually(inMap)
  await shoot(page, 'suggested-join')
  await eventually(async () => assert.equal(await pin.getAttribute('data-status'), 'confirmed'))
  assert.equal(await pin.innerText(), 'Join here')
  assert.ok((await chips(page)).some((c) => /^Join here: .* by road$/.test(c)))
  const [lon] = seen.gets[0].searchParams.get('lonlats').split('|')[1].split(',').map(Number)
  assert.ok(metres([lon, 57], at(0, 0)) > 1000, 'the road leads back to the start')
  assert.ok(seen.gets.length <= 3, `${seen.gets.length} requests`)
  await page.waitForTimeout(1000)
  await inMap()
  await shoot(page, 'join-here')
  seen.gets.length = 0
  await button(page, 'More').click()
  await button(page, 'Go to the start first').click()
  await shows(page, /Not at the start yet/)
  assert.equal(await pin.getAttribute('data-status'), 'suggested', 'the old road is still there')
  await eventually(async () => assert.equal(await pin.getAttribute('data-status'), 'confirmed'))
  const target = seen.gets[0].searchParams.get('lonlats').split('|')[1].split(',').map(Number)
  assert.ok(metres(target, at(0, 0)) < 50, 'it does not lead to the start')
  await button(page, 'More').click()
  await button(page, 'Join the route further on').waitFor()
  await app.close()
})

check('a missed stop: led back to it, until it is skipped with one tap', async () => {
  const app = await open({ plan: draft([at(0, 0), at(2000, 0), at(16000, 0)]) })
  const { page, seen } = app
  await start(app)
  await ride(app, path(at(0, 0), at(1000, 0)))
  await ride(app, path(at(1000, 0), at(1000, 700), at(4000, 700)), { pause: 45 })
  const skip = button(page, 'Skip stop: Bakery')
  await skip.waitFor()
  const box = await skip.boundingBox()
  assert.ok(box.height >= 56 && box.width >= 300 && box.y + box.height <= PHONE.height, 'too small, or out of view')
  await ride(app, [at(4010, 700), at(4020, 700)])
  await page.waitForTimeout(1200)
  await shoot(page, 'held-by-stop')
  // With a road found there is most to show, so that is when it has to fit.
  const phase = () => page.locator('.ride').getAttribute('data-phase')
  for (let east = 4030; await phase() !== 'returning'; east += 30) {
    assert.ok(east < 7000, 'no road found again')
    await ride(app, [at(east, 700)], { pause: 300 })
  }
  for (const size of VIEWS) {
    await page.setViewportSize(size)
    await page.waitForTimeout(300)
    for (const label of ['Arrival', 'To go', 'Time left']) {
      const b = await page.locator('.ride__figures').getByText(label, { exact: true }).boundingBox()
      const foot = await page.locator('.ride__foot').boundingBox()
      assert.ok(b.y >= foot.y && b.y + b.height <= size.height, `${label} is out of view at ${size.width}x${size.height}`)
    }
    for (const name of ['Skip stop: Bakery', 'Pause ride', 'More']) {
      const b = await button(page, name).boundingBox()
      assert.ok(b.y >= 0 && b.y + b.height <= size.height && b.x >= 0 && b.x + b.width <= size.width, `${name} is out of view at ${size.width}x${size.height}`)
    }
    const map = await page.locator('.ride__map').boundingBox()
    assert.ok(map.height >= 120, `the map is ${Math.round(map.height)} high at ${size.width}x${size.height}`)
    await shoot(page, `held-${size.width}x${size.height}`)
  }
  await page.setViewportSize(PHONE)
  seen.gets.length = 0
  await skip.click()
  await eventually(() => assert.ok(seen.gets.length > 0))
  const target = seen.gets[0].searchParams.get('lonlats').split('|')[1].split(',').map(Number)
  assert.ok(metres(target, at(0, 0)) > 3000, 'still led back')
  await skip.waitFor({ state: 'detached' })
  await app.close()
})

check('an approximate position: no turns, and every size of error has its own advice', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(1000, 0)))
  await shows(page, /Turn left/)
  const count = (await said(page)).length
  await ride(app, path(at(1000, 0), at(1500, 0)), { extra: { accuracy: 80 } })
  await shows(page, /Approximate position/)
  assert.equal(await panel(page).locator('.turn-icon').count(), 0)
  assert.equal((await said(page)).length, count)
  await page.waitForTimeout(400)
  await shoot(page, 'approximate')
  await ride(app, [at(1510, 0)], { extra: { accuracy: 2000 } })
  await shows(page, /Precise Location/)
  await app.close()
})

check('GPS lost and found again', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(1000, 0)))
  await shows(page, /Turn left/)
  await ride(app, [at(1010, 0)], { extra: { accuracy: 400 } })
  await shows(page, /GPS signal is weak/)
  assert.ok((await chips(page)).some((c) => c.startsWith('GPS weak ±400')))
  assert.equal(await panel(page).locator('.turn-icon').count(), 0)
  await ride(app, path(at(1050, 0), at(1200, 0)))
  await shows(page, /Turn left/)
  await app.close()
})

// --- interruptions ------------------------------------------------------------------

check('a reload in the middle of a ride resumes the same route without calculating it', async () => {
  const app = await open()
  const { page, seen } = app
  await start(app)
  await ride(app, path(STOPS[0], at(2000, 0), at(2000, 500)))
  const before = await figure(page, 'To go')
  await page.reload()
  await page.getByText('You have an unfinished ride').waitFor()
  await shoot(page, 'resume')
  await button(page, 'Resume ride').click()
  await shows(page, /Waiting for GPS/)
  assert.equal(await figure(page, 'To go'), before)
  assert.equal(await page.locator('.ride__stop').count(), 0, 'the visited stop stays visited')
  await ride(app, path(at(2000, 500), at(2000, 800)))
  await shows(page, /Turn right/)
  assert.equal(seen.gets.length, 0, 'the server was not asked')
  await app.close()
})

check('a ride can be discarded, which opens the plan again', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(300, 0)))
  await page.reload()
  await button(page, 'Discard it').click()
  await planned(app)
  await page.reload()
  await planned(app)
  assert.equal(await page.getByText('unfinished ride').count(), 0)
  await app.close()
})

check('going to the background and back restarts GPS and the wake lock', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(600, 0)))
  const asked = await page.evaluate(() => window.world.asked)
  await page.evaluate(() => window.world.setVisible(false))
  assert.equal((await running(page)).locks, 0)
  await sleep(5300)
  await page.evaluate(() => window.world.setVisible(true))
  await eventually(async () => assert.deepEqual(await running(page), { watchers: 1, locks: 1 }))
  assert.ok((await page.evaluate(() => window.world.asked)) > asked)
  await shows(page, /Waiting for GPS/)
  await ride(app, path(at(900, 0), at(1100, 0)))
  await shows(page, /Turn left/)
  // The system may take the lock away with the page still in view.
  await page.evaluate(() => window.world.dropLock())
  await eventually(async () => assert.equal((await running(page)).locks, 1))
  await app.close()
})

check('pause stops the sensors, end asks first, and the plan is still there', async () => {
  const app = await open()
  const { page, seen } = app
  await start(app)
  await ride(app, path(STOPS[0], at(600, 0)))
  await button(page, 'Pause ride').click()
  await shows(page, /Paused/)
  assert.deepEqual(await running(page), { watchers: 0, locks: 0 })
  const elapsed = await figure(page, 'Elapsed')
  await button(page, 'Resume ride').click()
  await eventually(async () => assert.deepEqual(await running(page), { watchers: 1, locks: 1 }))
  assert.equal(await figure(page, 'Elapsed'), elapsed)
  await button(page, 'More').click()
  await button(page, 'End ride').click()
  await shoot(page, 'end')
  await button(page, 'Keep riding').click()
  await panel(page).waitFor()
  await button(page, 'More').click()
  await button(page, 'End ride').click()
  await button(page, 'End ride').click()
  await button(page, 'Start navigation').first().waitFor()
  assert.deepEqual(await running(page), { watchers: 0, locks: 0 })
  const count = (await said(page)).length
  await page.waitForTimeout(1500)
  assert.equal((await said(page)).length, count, 'nothing speaks after the end')
  assert.equal(seen.gets.length, 0, 'the plan was not calculated again')
  await app.close()
})

// --- stops ----------------------------------------------------------------------------

check('roles: changed in the list, kept in a shared link, and a stop can be skipped', async () => {
  const app = await open()
  const { page, seen } = app
  await planned(app)
  if (await button(page, 'Show panel').isVisible()) await button(page, 'Show panel').click()
  const role = page.getByLabel('Bakery on a ride')
  assert.equal(await role.inputValue(), 'stop')
  const asked = seen.gets.length
  await page.waitForTimeout(500)
  await role.selectOption('shaping')
  await page.waitForTimeout(600)
  assert.ok(seen.gets.length - asked <= 2, 'only the pending server check, no new route')
  await page.reload()
  await planned(app)
  assert.equal(await role.inputValue(), 'shaping')
  await role.selectOption('stop')
  await start(app)
  await ride(app, path(STOPS[0], at(400, 0)))
  await button(page, 'More').click()
  await shoot(page, 'more')
  await button(page, 'Skip stop: Bakery').click()
  await eventually(async () => assert.equal(await page.locator('.ride__stop').count(), 0))
  await app.close()
})

// --- things that do not work everywhere ---------------------------------------------------

check('refused location says so and can be tried again', async () => {
  const app = await open()
  const { page } = app
  await planned(app)
  await page.evaluate(() => { window.world.denied = true })
  await button(page, 'Start navigation').first().click()
  await button(page, 'Start').click()
  await shows(page, /Location is off/)
  await page.evaluate(() => { window.world.denied = false })
  await button(page, 'Try again').click()
  await ride(app, path(STOPS[0], at(200, 0)))
  await shows(page, /Turn left/)
  await app.close()
})

for (const voice of ['none', 'broken']) {
  check(`speech ${voice === 'none' ? 'missing' : 'failing'} is shown before and during the ride`, async () => {
    const app = await open({ voice })
    const { page } = app
    await planned(app)
    await button(page, 'Start navigation').first().click()
    await button(page, 'Test voice').click()
    await page.getByText('Voice directions do not work in this browser', { exact: false }).waitFor()
    await button(page, 'Start').click()
    await ride(app, path(STOPS[0], at(300, 0)))
    await shows(page, /Turn left/)
    await eventually(async () => assert.ok((await chips(page)).includes('No voice: watch the screen')))
    await app.close()
  })
}

check('mute is kept, and silence means silence', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await button(page, 'Mute').click()
  const count = (await said(page)).length
  await ride(app, path(STOPS[0], at(1950, 0)))
  assert.equal((await said(page)).length, count)
  await page.reload()
  await button(page, 'Resume ride').click()
  await button(page, 'Voice on').waitFor()
  await app.close()
})

check('a route without turn directions is marked before and during the ride', async () => {
  const app = await open({ hints: false })
  const { page } = app
  await planned(app)
  await button(page, 'Start navigation').first().click()
  await page.getByText('The server sent no turn directions', { exact: false }).waitFor()
  await button(page, 'Start').click()
  await ride(app, path(STOPS[0], at(500, 0)))
  await shows(page, /Follow the line/)
  assert.ok((await chips(page)).includes('No turn directions'))
  await app.close()
})

check('without IndexedDB the ride still survives a reload', async () => {
  const app = await open({ storage: 'no-indexeddb' })
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(600, 0)))
  assert.ok(!(await chips(page)).some((c) => c.startsWith('Not saved')))
  await page.reload()
  await button(page, 'Resume ride').click()
  await ride(app, path(at(600, 0), at(800, 0)))
  await shows(page, /Turn left/)
  await app.close()
})

check('without any storage the ride works and says that it is not saved', async () => {
  const app = await open({ storage: 'none', plan: undefined })
  const { page } = app
  await page.locator('.maplibregl-canvas').waitFor()
  await page.waitForTimeout(600)
  await page.locator('.maplibregl-canvas').click({ position: { x: 90, y: 150 } })
  await page.waitForTimeout(400)
  await page.locator('.maplibregl-canvas').click({ position: { x: 260, y: 260 } })
  await start(app)
  await eventually(async () => assert.ok((await chips(page)).some((c) => c.startsWith('Not saved'))))
  await app.close()
})

// --- the screen --------------------------------------------------------------------------------

for (const viewport of VIEWS) {
  check(`everything fits and is easy to hit at ${viewport.width}x${viewport.height}`, async () => {
    const app = await open({ viewport })
    const { page } = app
    await start(app)
    await ride(app, path(STOPS[0], at(1200, 0)))
    await shows(page, /Turn left/)
    const inView = async (what) => {
      const boxes = await page.locator('.ride button:visible, .ride__figures dd').evaluateAll((all) => all.map((e) => {
        const r = e.getBoundingClientRect()
        return { text: e.textContent, tag: e.tagName, left: r.left, right: r.right, top: r.top, bottom: r.bottom, wide: e.scrollWidth - e.clientWidth }
      }))
      for (const b of boxes) {
        assert.ok(b.left >= 0 && b.right <= viewport.width && b.top >= 0 && b.bottom <= viewport.height, `${what}: "${b.text}" is outside`)
        assert.ok(b.wide <= 1, `${what}: "${b.text}" is cut off`)
        if (b.tag === 'BUTTON') assert.ok(b.bottom - b.top >= 48 && b.right - b.left >= 48, `${what}: "${b.text}" is too small`)
      }
    }
    await inView('riding')
    const map = await page.locator('.ride__map').boundingBox()
    assert.ok(map.height >= 150 && map.width >= 250, `map is ${Math.round(map.width)}x${Math.round(map.height)}`)
    await page.waitForTimeout(1000)
    await shoot(page, `${viewport.width}x${viewport.height}`)
    await button(page, 'More').click()
    await page.waitForTimeout(300)
    await inView('more')
    // The display follows the sun, so after dark it is the night map that has to be there.
    const night = await page.locator('.ride--night').count()
    assert.deepEqual(await colourAt(page, map.x + 20, map.y + 20), night ? [27, 36, 48] : [223, 231, 221], 'the map disappears behind the menu')
    await shoot(page, `${viewport.width}x${viewport.height}-more`)
    await app.close()
  })
}

check('two turns close together are shown together', async () => {
  const app = await open({ plan: draft([at(0, 0), at(1000, 0), at(1500, 120)]) })
  const { page } = app
  await start(app)
  await ride(app, path(at(0, 0), at(800, 0)))
  await shows(page, /200 m\s+Turn left/)
  await page.getByLabel('Then: Turn right').waitFor()
  await page.waitForTimeout(1000)
  await shoot(page, 'two-turns')
  await ride(app, path(at(800, 0), at(1000, 0), at(1000, 60)))
  await shows(page, /Turn right/)
  assert.equal(await page.locator('.ride__then').count(), 0)
  await app.close()
})

check('arrival, distance and time left are always in view', async () => {
  const app = await open()
  const { page, seen } = app
  const filled = async (when) => {
    for (const label of ['Arrival', 'To go', 'Time left']) {
      assert.match(await figure(page, label), /\d/, `${label} ${when}`)
      const box = await page.locator('.ride__figures').getByText(label, { exact: true }).boundingBox()
      assert.ok(box && box.y >= 0 && box.y + box.height <= PHONE.height, `${label} is out of view ${when}`)
    }
  }
  await start(app)
  await filled('before the first position')
  await ride(app, path(STOPS[0], at(1000, 0)))
  await filled('on the route')
  await ride(app, [at(1010, 0)], { extra: { accuracy: 400 } })
  await shows(page, /GPS signal is weak/)
  await filled('without a usable position')
  await button(page, 'More').click()
  await filled('with the menu open')
  await button(page, 'End ride').click()
  await filled('while asking about the end')
  await button(page, 'Keep riding').click()
  await button(page, 'Pause ride').click()
  await filled('while paused')
  await button(page, 'Resume ride').click()
  seen.delay = 2500
  await ride(app, path(at(1050, 0), at(2150, 0)))
  await linger(app, at(2150, 0))
  await shows(page, /Off the planned route/)
  await filled('off the route')
  await eventually(async () => assert.equal(await page.locator('.ride').getAttribute('data-phase'), 'returning'))
  await filled('on the way back')
  await app.close()
})

check('the map zooms with the speed and the next turn, unless the rider zooms', async () => {
  const app = await open()
  const { page } = app
  const zoom = async () => { await page.waitForTimeout(1300); return Number(await page.locator('.ride__canvas').getAttribute('data-zoom')) }
  await start(app)
  await ride(app, path(at(0, 0), at(300, 0)), { extra: { speed: 8 } })
  const slow = await zoom()
  await ride(app, path(at(300, 0), at(900, 0)), { extra: { speed: 33 } })
  const fast = await zoom()
  assert.ok(slow - fast > 1, `${slow} slowly, ${fast} fast`)
  await ride(app, path(at(900, 0), at(1850, 0)), { extra: { speed: 33 } })
  const turn = await zoom()
  assert.ok(turn - fast > 0.4, `${fast} on the way, ${turn} before the turn`)
  await button(page, 'Zoom out').click()
  await button(page, 'Zoom out').click()
  const own = await zoom()
  await ride(app, path(at(1850, 0), at(1950, 0)), { extra: { speed: 5 } })
  assert.equal(await zoom(), own)
  await button(page, 'Zoom with speed').click()
  assert.ok(await zoom() - own > 1)
  await app.close()
})

check('day and night, own zoom, and finding the rider again', async () => {
  const app = await open()
  const { page } = app
  await start(app)
  await ride(app, path(STOPS[0], at(500, 0)))
  await button(page, 'More').click()
  await button(page, 'Night').click()
  assert.equal(await page.locator('.ride--night').count(), 1)
  await page.waitForTimeout(500)
  await button(page, 'Back').click()
  await page.waitForTimeout(700)
  await shoot(page, 'night')
  await button(page, 'More').click()
  await button(page, 'Day').click()
  assert.equal(await page.locator('.ride--day').count(), 1)
  await button(page, 'Back').click()
  await button(page, 'Zoom in').click()
  await button(page, 'Zoom with speed').click()
  assert.equal(await button(page, 'Zoom with speed').count(), 0)
  assert.equal(await button(page, 'Recentre').count(), 0)
  const box = await page.locator('.ride__map').boundingBox()
  await page.mouse.move(box.x + 120, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x + 180, box.y + 300, { steps: 6 })
  await page.mouse.up()
  await button(page, 'Recentre').click()
  assert.equal(await button(page, 'Recentre').count(), 0)
  await app.close()
})

check('tapping the map during a ride does not change the plan', async () => {
  const app = await open()
  const { page, seen } = app
  await start(app)
  await ride(app, path(STOPS[0], at(300, 0)))
  const box = await page.locator('.ride__map').boundingBox()
  await page.touchscreen.tap(box.x + 100, box.y + 100)
  await page.waitForTimeout(700)
  await button(page, 'More').click()
  await button(page, 'End ride').click()
  await button(page, 'End ride').click()
  await button(page, 'Start navigation').first().waitFor()
  assert.equal(await page.locator('.waypoints li').count(), 3)
  assert.equal(seen.gets.length, 0)
  await app.close()
})

check('a real 133 km loop, with the positions a browser itself reports', async () => {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/navigation-loop.real.json', import.meta.url), 'utf8'))
  const line = fixture.features[0].geometry.coordinates
  const app = await open({ fixture, native: true, plan: draft([line[0], [23.75, 56.65], line[line.length - 1]], [undefined, 'shaping']) })
  const { page, context } = app
  await context.setGeolocation({ longitude: line[0][0], latitude: line[0][1], accuracy: 6 })
  await start(app)
  for (const [longitude, latitude] of line.slice(0, 24)) {
    await context.setGeolocation({ longitude, latitude, accuracy: 6 })
    await page.waitForTimeout(120)
  }
  await eventually(async () => assert.equal(await page.locator('.ride').getAttribute('data-phase'), 'riding'))
  assert.equal(await panel(page).locator('.turn-icon').first().count(), 1)
  assert.match(await figure(page, 'To go'), /^13[123] km$/)
  await page.reload()
  await button(page, 'Resume ride').click()
  await eventually(async () => assert.match(await figure(page, 'To go'), /^13[123] km$/))
  await app.close()
})

check('Google Maps and Waze links carry the right places', async () => {
  const app = await open()
  const { page } = app
  await planned(app)
  if (await button(page, 'Show panel').isVisible()) await button(page, 'Show panel').click()
  const href = async (name) => new URL(await page.getByRole('link', { name }).getAttribute('href'))
  const google = await href('Google Maps (approximate)')
  const [stop] = STOPS.slice(1)
  assert.equal(google.searchParams.get('destination'), `${STOPS[2][1].toFixed(5)},${STOPS[2][0].toFixed(5)}`)
  const vias = google.searchParams.get('waypoints').split('|')
  assert.equal(vias.length, 3)
  assert.ok(vias.includes(`${stop[1].toFixed(5)},${stop[0].toFixed(5)}`))
  assert.equal((await href('Waze to the finish')).searchParams.get('ll'), `${STOPS[2][1].toFixed(5)},${STOPS[2][0].toFixed(5)}`)
  await app.close()
})

// --- report -----------------------------------------------------------------------------------------

if (SHOTS) await mkdir(SHOTS, { recursive: true })
const results = []
let next = 0
await Promise.all(Array.from({ length: Number(process.env.E2E_WIDTH || 3) }, async () => {
  while (next < checks.length) {
    const i = next++
    const { name, fn } = checks[i]
    try { await fn(); results[i] = { status: 'PASS', name } } catch (err) {
      results[i] = { status: 'FAIL', name, detail: err.message.replace(/\s+/g, ' ').slice(0, 500) }
    }
  }
}))
await browser.close()
preview.kill()
for (const { status, name, detail } of results) console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ''}`)
const failed = results.filter((r) => r.status === 'FAIL').length
const summary = `ride in ${ENGINE} at ${new URL(BASE).pathname}: ${failed ? 'FAILED' : 'PASSED'} (${results.length - failed} passed, ${failed} failed)`
console.log(`\n${summary}`)
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
process.exit(failed ? 1 : 0)
