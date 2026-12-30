/**
 * Phone layout, touch, sharing, draft and base-path checks against the built
 * app, with the routing server and map style stubbed.
 *
 *   npm run build && node test/e2e/mobile.e2e.mjs
 *
 * E2E_BROWSER   chromium (default) or webkit
 * VITE_BASE     must match the build, e.g. /Motorcycle-planner/
 * E2E_OUT_DIR   build folder, default dist
 * E2E_PORT      default 4174
 * E2E_SHOTS     folder for screenshots; none are taken without it
 *
 * Every check ends as PASS, FAIL or UNVERIFIED, and a run with anything
 * UNVERIFIED is INCOMPLETE, never PASSED. If the map cannot be drawn the run
 * also exits non-zero. The one gap that is always there, multi-touch outside
 * Chromium, only warns; browser-tests.yml lists it as a skipped check.
 * This is browser emulation, not a real phone.
 */
import { chromium, webkit } from 'playwright'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import lz from 'lz-string'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const ENGINE = process.env.E2E_BROWSER || 'chromium'
const PORT = Number(process.env.E2E_PORT || 4174)
const BASE = new URL(process.env.VITE_BASE || '/', `http://localhost:${PORT}/`).href
const BASE_PATH = new URL(BASE).pathname
const SHOTS = process.env.E2E_SHOTS
const PHONES = [{ width: 360, height: 800 }, { width: 390, height: 844 }]
const SIDEWAYS = [{ width: 640, height: 360 }, { width: 844, height: 390 }]
const DESKTOP = { width: 1280, height: 800 }

const NO_MULTITOUCH = 'only Chromium can simulate multi-touch gestures; check on a real iPhone'

const checks = []
/** `needs` is why a check cannot run here; undefined means that it can. */
const check = (name, needs, fn) => checks.push({ name, needs, fn })

async function run({ name, needs, fn }) {
  if (needs) return { status: 'UNVERIFIED', name, detail: needs }
  try {
    // A check may return a note to print beside its result.
    return { status: 'PASS', name, detail: await fn() }
  } catch (err) {
    return { status: 'FAIL', name, detail: err.message.replace(/\s+/g, ' ').slice(0, 600) }
  }
}

/** Checks use separate browser contexts, so a few can run side by side. */
async function runAll(width = 3) {
  const done = []
  let next = 0
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < checks.length) {
      const i = next++
      done[i] = await run(checks[i])
    }
  }))
  return done
}
let results = []

async function startPreview() {
  const args = ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort']
  if (process.env.E2E_OUT_DIR) args.push('--outDir', process.env.E2E_OUT_DIR)
  const child = spawn(process.execPath, args, { stdio: 'ignore' })
  for (let i = 0; i < 60; i++) {
    const res = await fetch(BASE).catch(() => undefined)
    if (res?.ok) return child
    if (child.exitCode !== null) break
    await sleep(100)
  }
  child.kill()
  throw new Error(`vite preview did not serve ${BASE}. Build with the same VITE_BASE first.`)
}

const STYLE = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#12333f' } }] }

/** A straight-ish line through the requested points, in BRouter's response shape. */
function routeBody(url) {
  const points = new URL(url).searchParams.get('lonlats').split('|').map((p) => p.split(',').map(Number))
  const coordinates = points.slice(1).flatMap(([lon, lat], i) => {
    const [fromLon, fromLat] = points[i]
    return Array.from({ length: 50 }, (_, s) => [
      fromLon + ((lon - fromLon) * s) / 49, fromLat + ((lat - fromLat) * s) / 49, 20 + s])
  })
  const metres = coordinates.slice(1).reduce((sum, [lon, lat], i) =>
    sum + Math.hypot((lon - coordinates[i][0]) * 60800, (lat - coordinates[i][1]) * 111320), 0)
  // The time follows the requested speed, or the app would conclude that this
  // server ignores criteria.
  const speed = Number(new URL(url).searchParams.get('profile:maxSpeed') ?? 80)
  return { type: 'FeatureCollection', features: [{ type: 'Feature',
    properties: { 'track-length': String(Math.round(metres)), 'filtered ascend': '50', 'total-time': String(Math.round(metres / speed * 3.6)) },
    geometry: { type: 'LineString', coordinates } }] }
}

const preview = await startPreview()
const launcher = { chromium, webkit }[ENGINE]
const browser = await launcher.launch(
  ENGINE === 'chromium' && process.env.PLAYWRIGHT_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {})

async function open(viewport, touch = true, { hash = '', init, ...options } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, ...options })
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  /** `mode` and `delay` steer the routing stub; `gets` is what it was asked. */
  const seen = { assets: [], workers: [], errors: [], blobs: 0, gets: [], mode: 'ok', delay: 0 }
  page.on('worker', (w) => seen.workers.push(w.url()))
  page.on('pageerror', (e) => seen.errors.push(e.message))
  page.on('response', (r) => {
    const url = new URL(r.url())
    // MapLibre builds its worker in memory. WebKit reports that blob: URL as a
    // response, and its origin is ours, but it is not a file we serve.
    if (url.protocol === 'blob:') seen.blobs++
    else if (url.origin === new URL(BASE).origin) seen.assets.push({ path: url.pathname, status: r.status() })
  })
  await page.route('**/styles/liberty*', (r) => r.fulfill({ json: STYLE }))
  await page.route('**/brouter**', async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ json: { profileid: 'custom_mobile' } })
    seen.gets.push(new URL(r.request().url()).searchParams)
    if (seen.delay) await sleep(seen.delay)
    // A superseded request may already be gone.
    return r.fulfill(seen.mode === 'ok' ? { json: routeBody(r.request().url()) }
      : { status: 400, body: 'the server is having a bad day' }).catch(() => {})
  })
  await page.goto(BASE + hash, { waitUntil: 'load' })
  return { context, page, seen }
}

const ACTIONS = {
  destination: 'Add a destination', planning: 'Planning route…', choose: /^Choose route \(\d\)$/,
  start: 'Start navigation', retry: 'Retry route calculation',
}
const mainAction = (page) => page.locator('.action-bar__main')
const action = (page, name, timeout = 10_000) => page.locator('.action-bar')
  .getByRole('button', { name: ACTIONS[name], exact: true }).waitFor({ timeout })
/** The bar is whole, on screen, and on top of nothing the rider needs. */
async function clearOfEverything(page, size) {
  const bar = await page.locator('.action-bar').boundingBox()
  assert.ok(bar.x >= 0 && bar.y >= 0 && bar.x + bar.width <= size.width + 0.5 && bar.y + bar.height <= size.height + 0.5, `bar in view: ${JSON.stringify(bar)}`)
  const hidden = await page.evaluate(() => {
    const bar = document.querySelector('.action-bar')
    const b = bar.getBoundingClientRect()
    const reached = [...bar.querySelectorAll('button')].filter((el) => {
      const r = el.getBoundingClientRect()
      return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) || el.scrollWidth > el.clientWidth
    }).map((el) => `${el.textContent} is covered or cut off`)
    const under = [...document.querySelectorAll('.map-actions button, .map-notice, .maplibregl-ctrl, .sidebar__toggle, .sidebar__body, .sidebar__footer, .sidebar__header')]
      .filter((el) => el.getClientRects().length && !el.contains(bar))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.x < b.right - 0.5 && r.right > b.x + 0.5 && r.y < b.bottom - 0.5 && r.bottom > b.y + 0.5 })
      .map((el) => `${el.className} is under the bar`)
    return [...reached, ...under]
  })
  assert.deepEqual(hidden, [])
  return bar
}
const boxes = async (page) => ({
  bar: await page.locator('.action-bar').boundingBox(),
  map: await page.locator('.content').boundingBox(),
  panel: await page.locator('.sidebar').boundingBox(),
})
const near = (actual, expected, what) =>
  assert.ok(Math.abs(actual - expected) <= 2, `${what}: expected about ${expected}, got ${actual}`)
const shoot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${ENGINE}-${name}.png` })
}
const label = ({ width, height }) => `${width}x${height}`
const points = (page) => page.locator('.waypoints li').count()

/** A plan as a link carries it: stops in 1e-5 degrees, each relative to the last. */
const link = (stops, { c = [90, 65, 0, 2, 1, 11], ...extras } = {}) => '#r=' + lz.compressToEncodedURIComponent(JSON.stringify({
  v: 1, c, n: stops.map((s) => s[2]),
  w: stops.flatMap(([lon, lat], i) => {
    const [fromLon, fromLat] = stops[i - 1] ?? [0, 0]
    return [Math.round(lon * 1e5) - Math.round(fromLon * 1e5), Math.round(lat * 1e5) - Math.round(fromLat * 1e5)]
  }), ...extras }))
const RIGA = [[24.1052, 56.9496, 'Rīga'], [24.349, 57.12, 'Ķegums'], [24.6, 56.82, 'Līgatne']]
const LIEPAJA = [[21.01, 56.51, 'Liepāja'], [21.56, 57.39, 'Ventspils']]
/** WebKit can finish a tap before the page has handled it, so give the result a moment. */
async function eventually(assertion) {
  for (const end = Date.now() + 3000; ;) {
    try { return await assertion() } catch (err) { if (Date.now() > end) throw err }
    await sleep(50)
  }
}
const names = (page) => page.locator('.waypoints__name').allTextContents()
const button = (page, name) => page.getByRole('button', { name, exact: true })
const routed = (page) => page.locator('.stat').first().waitFor({ state: 'attached', timeout: 10_000 })
/**
 * After the first route the client asks two more, to learn whether the server
 * honours criteria. WebKit reports requests cut off by a reload as page errors.
 */
const serverChecked = (page) => page.waitForFunction(() =>
  Object.keys(sessionStorage).some((key) => key.startsWith('mp:params:')), null, { timeout: 10_000 })
const showPanel = async (page) => {
  if (await button(page, 'Show panel').isVisible()) await button(page, 'Show panel').click()
}
/** Playwright's own settle time: the camera moves for 0.6 s after a plan loads. */
const cameraStill = (page) => page.waitForTimeout(900)
/** Pixels in the colour of the planned route, as the rider would see them. */
async function routePixels(page) {
  const png = (await page.locator('.content').screenshot()).toString('base64')
  return page.evaluate(async (data) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const { data: px } = ctx.getImageData(0, 0, image.width, image.height)
    let n = 0
    for (let i = 0; i < px.length; i += 4) {
      if (Math.abs(px[i] - 255) < 12 && Math.abs(px[i + 1] - 107) < 25 && Math.abs(px[i + 2] - 53) < 25) n++
    }
    return n
  }, png)
}
/** The same count read from the map's own canvas, for pages opened with READABLE_MAP. */
const canvasPixels = (page) => page.evaluate(() => {
  const map = document.querySelector('canvas.maplibregl-canvas')
  const copy = Object.assign(document.createElement('canvas'), { width: map.width, height: map.height })
  const ctx = copy.getContext('2d')
  ctx.drawImage(map, 0, 0)
  const { data: px } = ctx.getImageData(0, 0, copy.width, copy.height)
  let n = 0
  for (let i = 0; i < px.length; i += 4) {
    if (Math.abs(px[i] - 255) < 12 && Math.abs(px[i + 1] - 107) < 25 && Math.abs(px[i + 2] - 53) < 25) n++
  }
  return n
})
/** The colour on screen at a point of the page. */
async function colourAt(page, x, y) {
  const png = (await page.screenshot({ clip: { x, y, width: 1, height: 1 } })).toString('base64')
  return page.evaluate(async (data) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')
    ctx.drawImage(image, 0, 0)
    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
  }, png)
}
/** Keeps what the map drew, which a browser may otherwise drop after showing it. */
const READABLE_MAP = `{
  const real = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (kind, options) {
    return real.call(this, kind, /webgl/.test(kind) ? { ...options, preserveDrawingBuffer: true } : options)
  }
}`
/** Stand-ins for the phone's own share sheet, which no automated browser opens. */
const shareSheet = (behaviour) => `
  window.shared = []
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !d.files || ${behaviour !== 'no-files'} })
  Object.defineProperty(navigator, 'share', { configurable: true, value: ${behaviour === 'missing' ? 'undefined' : `async (d) => {
    if (!navigator.userActivation?.isActive) throw new DOMException('no tap', 'NotAllowedError')
    if (${behaviour === 'cancel'}) throw new DOMException('cancelled', 'AbortError')
    window.shared.push({ title: d.title, url: d.url, files: await Promise.all((d.files ?? []).map(async (f) => [f.name, f.type, await f.text()])) })
  }`} })`
const clipboard = (works) => `
  window.copied = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => {
    if (!${works}) throw new DOMException('blocked', 'NotAllowedError')
    window.copied.push(t)
  } } })`

try {
  // --- can this browser draw the map at all? --------------------------------
  const probe = await browser.newPage()
  const hasWebGl = await probe.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))
  await probe.close()
  // The app cannot start without WebGL, so nothing below could run either.
  const noMap = hasWebGl ? undefined : `${ENGINE} has no WebGL2 here, so the map cannot be drawn`
  if (SHOTS) await mkdir(SHOTS, { recursive: true })

  // --- layout ----------------------------------------------------------------
  for (const size of PHONES) {
    check(`${label(size)}: map and panel share the screen, panel scrolls alone`, noMap, async () => {
      const { context, page } = await open(size)
      try {
        const { map, panel, bar } = await boxes(page)
        near(map.width, size.width, 'map width')
        near(map.height + panel.height + bar.height, size.height, 'map, panel and action bar height')
        near(panel.y, map.height, 'panel sits below the map')
        near(bar.y, map.height + panel.height, 'action bar sits below the panel')
        assert.ok(map.height >= size.height * 0.4, 'map keeps at least 40% of the height')
        const scroll = await page.evaluate(() => ({
          pageWidth: document.documentElement.scrollWidth,
          pageHeight: document.documentElement.scrollHeight,
          panel: getComputedStyle(document.querySelector('.sidebar__body')).overflowY,
          overflows: document.querySelector('.sidebar__body').scrollHeight > document.querySelector('.sidebar__body').clientHeight,
        }))
        assert.ok(scroll.pageWidth <= size.width, 'no sideways scrolling')
        assert.ok(scroll.pageHeight <= size.height, 'the page itself does not scroll')
        assert.equal(scroll.panel, 'auto')
        assert.ok(scroll.overflows, 'the panel is what scrolls')
        await shoot(page, `${label(size)}-open`)
      } finally { await context.close() }
    })
    check(`${label(size)}: closing the panel gives the map the whole screen`, noMap, async () => {
      const { context, page } = await open(size)
      try {
        await page.getByRole('button', { name: 'Hide panel', exact: true }).tap()
        const { map, bar } = await boxes(page)
        near(map.width, size.width, 'map width')
        near(map.height + bar.height, size.height, 'map and action bar height')
        await shoot(page, `${label(size)}-closed`)
        await page.getByRole('button', { name: 'Show panel', exact: true }).tap()
        assert.ok(await page.getByRole('heading', { name: 'Motorcycle Planner' }).isVisible())
      } finally { await context.close() }
    })
  }
  for (const size of SIDEWAYS) {
    check(`${label(size)}: sideways, map and panel sit side by side`, noMap, async () => {
      const { context, page } = await open(size)
      try {
        const { map, panel, bar } = await boxes(page)
        near(map.height + bar.height, size.height, 'map and action bar height')
        near(panel.height, map.height, 'panel height')
        assert.ok(bar.height <= 60, 'the action bar leaves room for the map')
        near(map.x, panel.width, 'map starts where the panel ends')
        assert.ok(map.width >= size.width * 0.5, 'map keeps at least half the width')
        await shoot(page, `${label(size)}-open`)
        await page.getByRole('button', { name: 'Hide panel', exact: true }).tap()
        near((await boxes(page)).map.width, size.width, 'map width with the panel closed')
      } finally { await context.close() }
    })
  }
  check('desktop: panel stays at 360 px and closing it widens the map', noMap, async () => {
    const { context, page } = await open(DESKTOP, false)
    try {
      const { map, panel } = await boxes(page)
      near(panel.width, 360, 'panel width')
      near(map.width, DESKTOP.width - 360, 'map width')
      near(map.height, DESKTOP.height, 'map height')
      await shoot(page, `desktop`)
      await page.getByRole('button', { name: 'Hide panel', exact: true }).click()
      near((await boxes(page)).map.width, DESKTOP.width, 'map width with the panel closed')
    } finally { await context.close() }
  })

  // --- touch -----------------------------------------------------------------
  check('buttons and fields are at least 44 px tall, and page zoom is allowed', noMap, async () => {
    const { context, page } = await open(PHONES[0])
    try {
      const small = await page.evaluate(() => [...document.querySelectorAll('button, select, input[type=range]')]
        .filter((el) => el.offsetParent && el.getBoundingClientRect().height < 44)
        .map((el) => `${el.textContent || el.ariaLabel || el.type} ${el.getBoundingClientRect().height}`))
      assert.deepEqual(small, [])
      const viewport = await page.locator('meta[name=viewport]').getAttribute('content')
      assert.doesNotMatch(viewport, /user-scalable|maximum-scale/)
    } finally { await context.close() }
  })
  check('two taps make a route, and the analysis worker loads', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1])
    try {
      await page.waitForTimeout(500)
      await page.touchscreen.tap(120, 200)
      await page.waitForFunction(() => document.querySelectorAll('.waypoints li').length === 1)
      await page.waitForTimeout(400) // two quick taps would be a double-tap zoom
      await page.touchscreen.tap(260, 300)
      await page.locator('.stat').first().waitFor({ timeout: 10_000 })
      assert.equal(await points(page), 2)
      const worker = seen.workers.find((url) => url.includes('evaluation.worker'))
      assert.ok(worker, 'analysis runs in a worker')
      assert.ok(new URL(worker).pathname.startsWith(BASE_PATH), `${worker} is under ${BASE_PATH}`)
      assert.deepEqual(seen.errors, [])
      await shoot(page, `route`)
    } finally { await context.close() }
  })
  check('dragging and pinching the map add no points',
    noMap ?? (ENGINE === 'chromium' ? undefined : NO_MULTITOUCH), async () => {
      const { context, page } = await open(PHONES[1])
      try {
        await page.waitForTimeout(500)
        const cdp = await context.newCDPSession(page)
        const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
        await touch('touchStart', [{ x: 100, y: 200, id: 0 }])
        for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: 100 + i * 15, y: 200 + i * 8, id: 0 }])
        await touch('touchEnd', [])
        await page.waitForTimeout(400)
        await touch('touchStart', [{ x: 170, y: 200, id: 0 }, { x: 220, y: 200, id: 1 }])
        for (let i = 1; i <= 8; i++) {
          await touch('touchMove', [{ x: 170 - i * 8, y: 200, id: 0 }, { x: 220 + i * 8, y: 200, id: 1 }])
        }
        await touch('touchEnd', [])
        await page.waitForTimeout(600)
        assert.equal(await points(page), 0)
        // Prove the map was listening, or the zero above would mean nothing.
        await page.touchscreen.tap(120, 200)
        await page.waitForFunction(() => document.querySelectorAll('.waypoints li').length === 1, null, { timeout: 5000 })
      } finally { await context.close() }
    })

  // --- planning: what to do next, and that something is happening ------------------
  const BAR_SIZES = [{ width: 360, height: 640 }, ...PHONES, ...SIDEWAYS, DESKTOP]
  for (const size of BAR_SIZES) for (const panelOpen of [true, false]) {
    check(`${label(size)}, panel ${panelOpen ? 'open' : 'closed'}: every next step is shown in the same clear place`, noMap, async () => {
      const phone = size !== DESKTOP
      const { context, page, seen } = await open(size, phone)
      const press = (target) => phone ? target.tap() : target.click()
      const name = `${label(size)}-${panelOpen ? 'open' : 'closed'}`
      const places = []
      const heights = []
      const look = async (stage) => {
        await action(page, stage)
        const bar = await clearOfEverything(page, size)
        if (stage !== 'retry') heights.push(bar.height)
        const box = await mainAction(page).boundingBox()
        assert.ok(box.height >= 44)
        // A failure adds its reason above; the button itself stays where it was.
        places.push([stage, box.x, box.y + box.height, box.width])
        if (['360x640', '390x844', '844x390', '1280x800'].includes(label(size))) await shoot(page, `${name}-${stage}`)
        return bar
      }
      try {
        await page.waitForTimeout(500)
        if (!panelOpen) await press(button(page, 'Hide panel'))
        await look('destination')
        seen.delay = 1500
        await page.evaluate((hash) => { location.hash = hash }, link(RIGA))
        // Opening a link closes the panel on a phone.
        if (phone && panelOpen) await press(button(page, 'Show panel'))
        await page.locator('.map-planning').waitFor()
        await look('planning')
        await look('start')
        await page.locator('.map-planning').waitFor({ state: 'detached' })
        assert.equal(await page.locator('.sidebar').isVisible(), panelOpen)

        seen.delay = 0
        seen.mode = 'fail'
        await showPanel(page)
        await button(page, 'Touring').click()
        await action(page, 'retry')
        if (!panelOpen) await press(button(page, 'Hide panel'))
        await look('retry')
        assert.ok(await page.locator('.action-bar').getByRole('alert').isVisible())
        seen.mode = 'ok'
        await press(mainAction(page))
        await look('start')

        await showPanel(page)
        await button(page, 'Generate round trip').click()
        await action(page, 'choose')
        await button(page, 'Generate round trip').waitFor()
        if (!panelOpen) await press(button(page, 'Hide panel'))
        await look('choose')
        await press(mainAction(page))
        const use = await button(page, 'Use').first().boundingBox()
        const list = await page.locator('.sidebar__body').boundingBox()
        assert.ok(use.y >= list.y && use.y + use.height <= list.y + list.height, 'the first suggestion is in view')
        if (!panelOpen) await press(button(page, 'Hide panel'))

        for (const [stage, ...place] of places) place.forEach((v, i) => near(v, places[0][i + 1], `${stage} in the same place`))
        // A bar that grows and shrinks would shift the map under the finger.
        assert.equal(new Set(heights).size, 1, `one height for all: ${heights}`)
        assert.deepEqual(seen.errors, [])
      } finally { await context.close() }
    })
  }
  check('a slow route shows a card that lets the next point through', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1])
    try {
      await page.waitForTimeout(500)
      await page.touchscreen.tap(120, 100)
      await page.waitForTimeout(400)
      seen.delay = 2500
      await page.touchscreen.tap(260, 300)
      await page.locator('.map-planning').waitFor()
      const card = await page.locator('.map-planning').boundingBox()
      await page.touchscreen.tap(card.x + card.width / 2, card.y + card.height / 2)
      await eventually(async () => assert.equal(await points(page), 3))
      await routed(page)
      await eventually(async () => assert.equal(await page.locator('.map-planning').count(), 0))
    } finally { await context.close() }
  })
  check('the card waits, so that quick answers cause no flash', noMap, async () => {
    const { context, page } = await open(PHONES[1], true, { init: `
      let edited = 0
      window.waits = []
      new MutationObserver((changes) => {
        for (const node of changes.flatMap((c) => [...c.addedNodes])) {
          if (node.matches?.('.waypoints li') || node.querySelector?.('.waypoints li')) edited = performance.now()
          if (node.matches?.('.map-planning')) window.waits.push(performance.now() - edited)
        }
      }).observe(document, { childList: true, subtree: true })` })
    try {
      await page.waitForTimeout(500)
      await page.touchscreen.tap(120, 100)
      await page.waitForTimeout(400)
      await page.touchscreen.tap(260, 300)
      await action(page, 'start')
      await page.waitForTimeout(600)
      // A busy test machine may answer late, but the card must never come early.
      const waits = await page.evaluate(() => window.waits)
      assert.ok(waits.every((ms) => ms >= 440), `the card came after ${waits} ms`)
    } finally { await context.close() }
  })
  for (const size of [PHONES[0], ...SIDEWAYS, DESKTOP]) {
    check(`${label(size)}: a loop search covers the screen until its first result, then never moves the page`, noMap, async () => {
      const { context, page, seen } = await open(size, size !== DESKTOP, { hash: link(RIGA) })
      const scrolled = () => page.locator('.sidebar__body').evaluate((el) => el.scrollTop)
      try {
        await action(page, 'start')
        await showPanel(page)
        seen.delay = 900
        await button(page, 'Generate round trip').click()
        const overlay = page.getByRole('dialog', { name: 'Planning your route' })
        await overlay.waitFor({ timeout: 1000 })
        const box = await page.locator('.planning').boundingBox()
        assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, size.width, size.height])
        const cancel = await button(page, 'Cancel generation').boundingBox()
        assert.ok(cancel.y >= 0 && cancel.y + cancel.height <= size.height, 'Cancel is in view')
        assert.match(await overlay.innerText(), /Searching for loops…[\s\S]*server requests used, including retries/)
        await page.waitForTimeout(300)
        await shoot(page, `${label(size)}-search`)

        await page.locator('.candidates li').first().waitFor()
        await eventually(async () => assert.equal(await overlay.count(), 0))
        assert.ok(await page.getByText('Still searching for more', { exact: false }).first().isVisible())
        const use = await button(page, 'Use').first().boundingBox()
        const list = await page.locator('.sidebar__body').boundingBox()
        assert.ok(use.y >= list.y && use.y + use.height <= list.y + list.height, 'the first suggestion is in view')
        await shoot(page, `${label(size)}-search-first`)
        const reading = await scrolled()
        assert.ok(reading > 0)
        await page.locator('.sidebar__body').evaluate((el) => { el.scrollTop = 40 })
        await button(page, 'Generate round trip').waitFor({ timeout: 15_000 })
        await page.waitForTimeout(200)
        assert.equal(await scrolled(), 40, 'the end of the search does not scroll')
        assert.equal(await page.locator('.search-more').count(), 0)
        assert.deepEqual(seen.errors, [])
      } finally { await context.close() }
    })
  }
  check('Cancel closes the search at once, restores the route, and late answers change nothing', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA) })
    try {
      await action(page, 'start')
      const before = await mainAction(page).innerText()
      await showPanel(page)
      seen.delay = 1500
      await button(page, 'Generate round trip').click()
      await button(page, 'Cancel generation').tap()
      await eventually(async () => assert.equal(await page.locator('.planning').count(), 0))
      await action(page, 'start', 500)
      const asked = seen.gets.length
      await page.waitForTimeout(2200)
      assert.equal(await page.locator('.candidates li').count(), 0)
      assert.equal(await mainAction(page).innerText(), before)
      assert.equal(seen.gets.length, asked, 'nothing more is asked of the server')
      await mainAction(page).tap()
      await page.getByRole('heading', { name: 'Start navigation' }).waitFor()
      await shoot(page, 'start-navigation')
      await button(page, 'Not now').tap()
      await action(page, 'start')
    } finally { await context.close() }
  })
  check('a search that finds nothing gives way to the reason', noMap, async () => {
    const { context, page, seen } = await open(PHONES[0], true, { hash: link(RIGA) })
    try {
      await action(page, 'start')
      await showPanel(page)
      seen.mode = 'fail'
      await button(page, 'Generate round trip').click()
      const reason = page.locator('#round-trip-results .warn')
      await reason.waitFor({ timeout: 15_000 })
      await eventually(async () => assert.equal(await page.locator('.planning').count(), 0))
      const box = await reason.boundingBox()
      const list = await page.locator('.sidebar__body').boundingBox()
      assert.ok(box.y >= list.y && box.y + box.height <= list.y + list.height, 'the reason is in view')
      const again = await button(page, 'Generate round trip').boundingBox()
      assert.ok(again.y >= list.y && again.y + again.height <= box.y, 'and so is the button to try again')
      await action(page, 'start')
    } finally { await context.close() }
  })
  check('with reduced motion nothing moves, but the seconds still count', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA), reducedMotion: 'reduce' })
    try {
      await action(page, 'start')
      await showPanel(page)
      seen.delay = 4000
      await button(page, 'Generate round trip').click()
      await page.getByText('2 s so far').waitFor({ timeout: 5000 })
      assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length), 0)
    } finally { await context.close() }
  })

  // --- sharing ---------------------------------------------------------------
  check('a shared route opens in a clean browser with the same stops and criteria', noMap, async () => {
    const sender = await open(PHONES[1], true, { hash: link(RIGA, { l: [150000, 2], h: 75 }), init: shareSheet('ok') })
    let url
    try {
      await routed(sender.page)
      await showPanel(sender.page)
      await sender.page.getByRole('slider').first().fill('40')
      await sender.page.waitForTimeout(400)
      await sender.page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Share route' && !b.disabled))
      await button(sender.page, 'Share route').tap()
      const [sent] = await sender.page.evaluate(() => window.shared)
      assert.equal(sent.title, 'Motorcycle Planner')
      url = sent.url
      assert.ok(url.startsWith(`${BASE}#r=`), `${url} keeps the page path`)
    } finally { await sender.context.close() }

    const { context, page, seen } = await open(PHONES[1], true, { hash: url.slice(BASE.length) })
    try {
      await routed(page)
      await cameraStill(page)
      assert.equal(await button(page, 'Show panel').isVisible(), true, 'a phone opens on the map')
      assert.ok(await routePixels(page) > 200, 'the route is drawn on the map')
      await shoot(page, 'shared-link')
      // Once per visit the client also asks for the same points at two extreme
      // speeds, to learn whether the server honours criteria.
      const plans = seen.gets.filter((q) => !['25', '250'].includes(q.get('profile:maxSpeed')))
      assert.equal(plans.length, 1, 'routed once, nothing generated')
      assert.equal(plans[0].get('heading'), '75')
      await showPanel(page)
      assert.deepEqual(await names(page), ['Rīga', 'Ķegums', 'Līgatne'])
      assert.equal(await page.getByRole('slider').first().inputValue(), '40')
      await button(page, 'Export GPX').scrollIntoViewIfNeeded()
      await shoot(page, 'share-panel')

      await page.reload()
      await routed(page)
      await showPanel(page)
      assert.deepEqual(await names(page), ['Rīga', 'Ķegums', 'Līgatne'])
      const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Export GPX').tap()])
      const gpx = await readFile(await file.path(), 'utf8')
      assert.match(gpx, /<trkpt/)
      assert.match(gpx, /Ķegums/)
      assert.deepEqual(seen.errors, [])
    } finally { await context.close() }
  })
  check('cancelling the share sheet says nothing; without one the link is copied', noMap, async () => {
    for (const [sheet, works, expected] of [['cancel', true, 'nothing'], ['missing', true, 'copied'], ['missing', false, 'manual']]) {
      const { context, page } = await open(PHONES[0], true, { hash: link(RIGA), init: shareSheet(sheet) + clipboard(works) })
      try {
        await routed(page)
        await showPanel(page)
        await button(page, 'Share route').tap()
        await page.waitForTimeout(300)
        const field = page.locator('input.manual-link')
        assert.equal(await page.getByText('Link copied.').count(), expected === 'copied' ? 1 : 0, `${expected}: message`)
        assert.equal(await field.count(), expected === 'manual' ? 1 : 0, `${expected}: link field`)
        const url = expected === 'copied' ? (await page.evaluate(() => window.copied))[0]
          : expected === 'manual' ? await field.inputValue() : `${BASE}#r=`
        assert.ok(url.startsWith(`${BASE}#r=`))
        assert.deepEqual(await page.evaluate(() => window.copied.length), expected === 'copied' ? 1 : 0)
      } finally { await context.close() }
    }
  })
  check('Share GPX hands over the file, or downloads it where files cannot be shared', noMap, async () => {
    for (const sheet of ['ok', 'no-files']) {
      const { context, page } = await open(PHONES[0], true, { hash: link(RIGA), init: shareSheet(sheet) })
      try {
        await routed(page)
        await showPanel(page)
        await page.getByPlaceholder('Route name').fill('Vidzemes loks')
        const download = sheet === 'ok' ? undefined : page.waitForEvent('download')
        await button(page, 'Share GPX').tap()
        const [name, body] = download
          ? [(await download).suggestedFilename(), await readFile(await (await download).path(), 'utf8')]
          : await page.waitForFunction(() => window.shared[0]?.files[0]).then((h) => h.jsonValue()).then(([n, , text]) => [n, text])
        assert.equal(name, 'Vidzemes-loks.gpx')
        assert.match(body, /<trkpt/)
      } finally { await context.close() }
    }
  })
  check('sharing and export are off until there is a finished route', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA) })
    const enabled = async () => {
      const states = await Promise.all(['Share route', 'Copy link', 'Share GPX', 'Export GPX', 'Export GeoJSON']
        .map((name) => button(page, name).isEnabled()))
      assert.ok(states.every((s) => s === states[0]), `all five agree: ${states}`)
      return states[0]
    }
    try {
      await routed(page)
      await showPanel(page)
      assert.equal(await enabled(), true, 'finished route')
      seen.delay = 1200
      await page.getByRole('slider').first().fill('10')
      await page.waitForTimeout(600)
      assert.equal(await enabled(), false, 'while routing')
      await page.waitForTimeout(1200)
      seen.delay = 0
      await button(page, 'Generate round trip').tap()
      await page.waitForSelector('.candidates li')
      assert.equal(await enabled(), false, 'while suggestions wait')
      await button(page, 'Generate round trip').waitFor()
      assert.equal(await enabled(), false, 'suggestions found but none chosen')
      seen.mode = 'fail'
      await page.getByRole('slider').first().fill('20')
      await page.waitForTimeout(900)
      assert.equal(await enabled(), false, 'after a failure')
    } finally { await context.close() }
  })
  check('a damaged link is explained; a routing failure keeps the stops and offers Retry', noMap, async () => {
    const bad = await open(PHONES[1], true, { hash: '#r=not-a-route' })
    try {
      await bad.page.getByText('This route link is damaged or incomplete').waitFor()
      assert.equal(bad.seen.gets.length, 0)
      await shoot(bad.page, 'invalid-link')
      await button(bad.page, 'OK').tap()
      await eventually(async () => assert.equal(await bad.page.locator('.map-notice').count(), 0))
    } finally { await bad.context.close() }

    const { context, page, seen } = await open(PHONES[1])
    try {
      seen.mode = 'fail'
      // The same tab: opening a link here must work without a reload.
      await page.evaluate((hash) => { location.hash = hash }, link(RIGA))
      await button(page, 'Retry route calculation').waitFor()
      assert.equal(await page.getByText('damaged or incomplete').count(), 0)
      await shoot(page, 'routing-failed')
      seen.mode = 'ok'
      await button(page, 'Retry route calculation').tap()
      await routed(page)
      await showPanel(page)
      assert.deepEqual(await names(page), ['Rīga', 'Ķegums', 'Līgatne'])
    } finally { await context.close() }
  })

  // --- draft and stored data ---------------------------------------------------
  check('a draft survives a reload and waits behind a shared link', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1])
    try {
      await page.waitForTimeout(500)
      await page.touchscreen.tap(120, 200)
      await page.waitForTimeout(400)
      await page.touchscreen.tap(260, 300)
      await routed(page)
      const before = await page.locator('.waypoints__coords').allTextContents()
      await serverChecked(page)
      await page.reload()
      await routed(page)
      assert.deepEqual(await page.locator('.waypoints__coords').allTextContents(), before, `after a reload, expected ${before}`)

      await page.evaluate((hash) => { location.hash = hash }, link(LIEPAJA))
      await button(page, 'Open my draft').waitFor()
      await cameraStill(page)
      await shoot(page, 'draft-kept')
      await showPanel(page)
      assert.deepEqual(await names(page), ['Liepāja', 'Ventspils'])
      await button(page, 'Remove Ventspils').tap()
      await eventually(async () => assert.deepEqual(await names(page), ['Liepāja']))
      await button(page, 'Open my draft').tap()
      await eventually(async () => {
        const stops = await page.locator('.waypoints__coords').allTextContents()
        assert.deepEqual(stops, before, `draft opened: expected ${before}, got ${stops}`)
      })
      assert.equal(new URL(page.url()).hash, '')
      assert.deepEqual(seen.errors, [])
    } finally { await context.close() }
  })
  check('blocked storage does not stop planning, and the rider is told', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { init: `
      for (const area of ['localStorage', 'sessionStorage']) Object.defineProperty(window, area, { get() { throw new DOMException('blocked', 'SecurityError') } })` })
    try {
      await page.waitForTimeout(500)
      await page.touchscreen.tap(120, 200)
      await page.waitForTimeout(400)
      await page.touchscreen.tap(260, 300)
      await routed(page)
      assert.ok(await page.getByText('This browser is not keeping your plan').isVisible())
      assert.deepEqual(seen.errors, [])
    } finally { await context.close() }
  })
  check('stored data can be cleared and stays cleared', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA) })
    try {
      await routed(page)
      await showPanel(page)
      await button(page, 'Save').tap()
      await eventually(async () => assert.equal(await page.locator('.saved li').count(), 1))
      await cameraStill(page)
      // The reason of a failure makes the action bar higher, so clearing resizes the map.
      seen.mode = 'fail'
      await button(page, 'Touring').click()
      await action(page, 'retry')
      await button(page, 'Clear stored data').tap()
      await button(page, 'Delete everything').tap()
      await page.getByText('Stored data cleared.').waitFor()
      await page.waitForTimeout(600)
      assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), [])
      await page.reload()
      assert.equal(await points(page), 0)
      assert.equal(await page.locator('.saved li').count(), 0)
    } finally { await context.close() }
  })

  // --- map -----------------------------------------------------------------------
  check('the map opens on Latvia, then where it was left', noMap, async () => {
    const { context, page } = await open(DESKTOP, false)
    const tapCentre = async () => {
      const { map } = await boxes(page)
      await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2)
      return (await page.locator('.waypoints__coords').last().textContent()).match(/-?\d+\.\d+/g).map(Number)
    }
    const close = ([a, b], [c, d], what) => assert.ok(Math.abs(a - c) < 0.05 && Math.abs(b - d) < 0.05, `${what}: ${a}, ${b}`)
    try {
      await page.waitForTimeout(500)
      const first = await tapCentre()
      close([...first].sort((a, b) => a - b), [24.1052, 56.9496], 'Riga')
      await button(page, 'Clear').click()
      const { map } = await boxes(page)
      await page.mouse.move(map.x + 500, map.y + 300)
      await page.mouse.down()
      await page.mouse.move(map.x + 300, map.y + 200, { steps: 8 })
      await page.waitForTimeout(200) // let go while still, so the map does not glide on
      await page.mouse.up()
      await page.waitForTimeout(500)
      const moved = await tapCentre()
      assert.ok(Math.abs(moved[0] - first[0]) + Math.abs(moved[1] - first[1]) > 0.2, 'the map moved')
      await button(page, 'Clear').click()
      await page.reload()
      await page.waitForTimeout(500)
      close(await tapCentre(), moved, 'after a reload')
    } finally { await context.close() }
  })
  check('My location asks only when tapped, and a refusal is explained', noMap, async () => {
    const count = `
      window.asked = 0
      const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation)
      Object.defineProperty(navigator.geolocation, 'getCurrentPosition', { value: (...a) => { window.asked++; return real(...a) } })`
    const allowed = await open(PHONES[1], true, { init: count, permissions: ['geolocation'], geolocation: { latitude: 57.31, longitude: 25.27 } })
    try {
      await allowed.page.waitForTimeout(500)
      assert.equal(await allowed.page.evaluate(() => window.asked), 0, 'not asked on load')
      await button(allowed.page, 'My location').tap()
      await allowed.page.locator('.my-location').waitFor()
      await cameraStill(allowed.page)
      const dot = await allowed.page.locator('.my-location').boundingBox()
      const { map } = await boxes(allowed.page)
      near(dot.x + dot.width / 2, map.x + map.width / 2, 'dot in the middle')
      await allowed.page.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2)
      await allowed.page.waitForFunction(() => document.querySelectorAll('.waypoints li').length === 1)
    } finally { await allowed.context.close() }

    const refused = await open(PHONES[1], true, { init: `
      Object.defineProperty(navigator.geolocation, 'getCurrentPosition', { value: (_ok, fail) => fail({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 }) })` })
    try {
      await refused.page.waitForTimeout(500)
      await button(refused.page, 'My location').tap()
      await refused.page.locator('.map-actions [role=alert], .map-actions [role=status]').first().waitFor()
      await shoot(refused.page, 'location-refused')
      await refused.page.touchscreen.tap(120, 250)
      await refused.page.waitForFunction(() => document.querySelectorAll('.waypoints li').length === 1)
    } finally { await refused.context.close() }
  })
  check('a stop can be added between two others by touch, and Fit route brings it all back', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA) })
    try {
      await routed(page)
      await cameraStill(page)
      await showPanel(page)
      await page.waitForTimeout(400)
      await button(page, 'Add a stop after Rīga').tap()
      await page.getByText('Tap the map to add a stop between Rīga and Ķegums').waitFor()
      await shoot(page, 'insert-stop')
      await page.touchscreen.tap(60, 250)
      await page.waitForFunction(() => document.querySelectorAll('.waypoints li').length === 4)
      assert.deepEqual(await names(page), ['Rīga', 'Via 1', 'Ķegums', 'Līgatne'])
      assert.equal(await page.locator('.map-notice').count(), 0)
      await page.waitForTimeout(900)
      await page.getByRole('button', { name: 'Zoom in' }).tap()
      await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'Zoom in' }).tap()
      await page.waitForTimeout(500)
      await button(page, 'Fit route').tap()
      await cameraStill(page)
      const { map } = await boxes(page)
      for (const pin of await page.locator('.maplibregl-marker').all()) {
        const box = await pin.boundingBox()
        assert.ok(box.x >= 0 && box.x + box.width <= map.width && box.y >= 0 && box.y + box.height <= map.y + map.height, 'every stop is in view')
        const covered = await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest('.maplibregl-marker'),
          { x: box.x + box.width / 2, y: box.y + 12 })
        assert.equal(covered, false, 'no button sits on top of a stop')
      }
      assert.deepEqual(seen.errors, [])
    } finally { await context.close() }
  })

  check('Clear beside Fit route empties the plan in one tap, and Undo brings it back', noMap, async () => {
    for (const size of [{ width: 320, height: 568 }, ...PHONES, ...SIDEWAYS, DESKTOP]) {
      const { context, page, seen } = await open(size, size !== DESKTOP, { hash: link(RIGA), init: READABLE_MAP })
      try {
        await routed(page)
        await cameraStill(page)
        assert.ok(await canvasPixels(page) > 0, 'the route is on the canvas')
        const tops = await page.locator('.map-actions button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top))
        assert.equal(tops.length, 3)
        assert.equal(new Set(tops).size, 1, `${label(size)}: the buttons share one row`)
        await button(page, 'Clear route').click()
        await page.getByText('Route cleared.').waitFor()
        await eventually(async () => assert.equal(await points(page), 0))
        assert.equal(await page.locator('.maplibregl-marker').count(), 0)
        // The map redraws a little after the plan has gone.
        await eventually(async () => {
          const drawn = await canvasPixels(page)
          const shown = await routePixels(page)
          assert.ok(drawn === 0 && shown === 0,
            `${label(size)}: route pixels left: ${drawn} on the canvas, ${shown} on the screenshot`)
        })
        assert.equal(new URL(page.url()).hash, '')
        assert.ok(await button(page, 'Clear route').isDisabled())
        await shoot(page, `cleared-${label(size)}`)
        await button(page, 'Undo').click()
        await routed(page)
        await cameraStill(page)
        assert.deepEqual(await names(page), RIGA.map((s) => s[2]))
        assert.ok(await routePixels(page) > 0, 'the route is drawn again')
        assert.match(new URL(page.url()).hash, /^#r=/)
        assert.equal(await page.locator('.map-notice').count(), 0)
        await shoot(page, `clear-undone-${label(size)}`)
        assert.deepEqual(seen.errors, [])
      } finally { await context.close() }
    }
  })

  check('a finish too far to plan is refused before the server is asked, and says where it can go', noMap, async () => {
    const view = `localStorage.setItem('motorcycle-planner:map-view:v1', JSON.stringify({ lon: 24.1, lat: 55.2, zoom: 5 }));`
    // A pixel is about 1.4 km, so 320 km is some 230 px.
    for (const size of [PHONES[0], DESKTOP]) {
      const { context, page, seen } = await open(size, size !== DESKTOP, { init: view + READABLE_MAP })
      try {
        await page.waitForTimeout(700)
        if (size !== DESKTOP) await button(page, 'Hide panel').tap()
        await page.waitForTimeout(300)
        const { map } = await boxes(page)
        const [x, y] = [map.x + map.width / 2, map.y + map.height / 2]
        const tap = (dx, dy) => size === DESKTOP ? page.mouse.click(x + dx, y + dy) : page.touchscreen.tap(x + dx, y + dy)
        await tap(0, -110)
        await eventually(async () => assert.equal(await points(page), 1))
        await page.getByText('up to 320 km away').first().waitFor()
        await page.waitForTimeout(400)
        await shoot(page, `reach-${label(size)}`)
        assert.deepEqual(await colourAt(page, x, y - 40), [18, 51, 63], 'the map is untouched where the finish can go')
        const [, green] = await colourAt(page, x, y + 170)
        assert.ok(green < 45, `and darker beyond: ${green}`)

        await tap(0, 170)
        await page.getByText('Too far to plan:').waitFor()
        assert.match(await page.locator('.map-notice').innerText(), /[34]\d\d km in a straight line\. From Start it can be at most 320 km/)
        assert.equal(await page.locator('.marker--refused').count(), 1)
        assert.equal(await points(page), 1)
        await page.waitForTimeout(800)
        assert.equal(seen.gets.length, 0, 'the server was not asked')
        await clearOfEverything(page, size).catch((err) => { if (size !== DESKTOP) throw err })
        await shoot(page, `too-far-${label(size)}`)

        await tap(0, 60)
        await routed(page)
        assert.equal(await points(page), 2)
        assert.equal(await page.locator('.marker--refused, .map-notice').count(), 0)
        if (size !== DESKTOP) continue
        // The finish cannot be dragged out of reach either.
        const places = await page.locator('.waypoints__coords').allTextContents()
        await page.waitForTimeout(1500) // the app's own check of the server follows the first route
        const asked = seen.gets.length
        await page.mouse.move(x, y + 45)
        await page.mouse.down()
        await page.mouse.move(x, y + 80, { steps: 4 })
        assert.equal(await page.locator('.marker--too-far').count(), 0)
        await page.mouse.move(x, y + 190, { steps: 4 })
        assert.equal(await page.locator('.marker--too-far').count(), 1)
        await shoot(page, 'dragged-too-far')
        await page.mouse.up()
        await page.getByText('Too far to plan:').waitFor()
        await page.waitForTimeout(800)
        assert.deepEqual(await page.locator('.waypoints__coords').allTextContents(), places)
        assert.equal(seen.gets.length, asked)
        await button(page, 'OK').click()
        assert.equal(await page.locator('.marker--too-far').count(), 0)
        assert.deepEqual(seen.errors, [])
      } finally { await context.close() }
    }
  })

  // --- older browsers ----------------------------------------------------------
  check('works without AbortSignal.any and AbortSignal.timeout', noMap, async () => {
    const { context, page, seen } = await open(PHONES[1], true, { hash: link(RIGA), init: 'delete AbortSignal.any; delete AbortSignal.timeout' })
    try {
      await routed(page)
      assert.equal(await page.evaluate(() => 'any' in AbortSignal || 'timeout' in AbortSignal), false)
      assert.deepEqual(seen.errors, [])
    } finally { await context.close() }
  })
  check('without WebGL the rest of the app still starts and says why there is no map', undefined, async () => {
    const { context, page } = await open(PHONES[1], true, { init: `
      const real = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : real.call(this, kind, ...rest) }` })
    try {
      await page.getByText('This browser cannot draw the map').waitFor({ timeout: 5000 })
      assert.ok(await page.getByRole('heading', { name: 'Motorcycle Planner' }).isVisible())
    } finally { await context.close() }
  })

  // --- base path ---------------------------------------------------------------
  check(`every file loads from ${BASE_PATH}`, undefined, async () => {
    const { context, page, seen } = await open(DESKTOP, false)
    try {
      const icon = await page.locator('link[rel=icon]').getAttribute('href')
      assert.equal(new URL(icon, BASE).pathname, `${BASE_PATH}favicon.svg`)
      const res = await page.request.get(new URL(icon, BASE).href)
      assert.match(res.headers()['content-type'], /svg/)
      await page.waitForTimeout(1000) // late requests count too
      const bad = seen.assets.filter((a) => a.status >= 400 || !a.path.startsWith(BASE_PATH))
      assert.equal(bad.length, 0, `not served correctly: ${bad.map((a) => `${a.status} ${a.path}`).join(', ')}`)
      for (const kind of [/\.js$/, /\.css$/]) assert.ok(seen.assets.some((a) => kind.test(a.path)), `${kind} was loaded`)
      return `${seen.assets.length} files checked, ${seen.blobs} in-memory blob URLs ignored`
    } finally { await context.close() }
  })

  results = await runAll()
} finally {
  await browser.close()
  preview.kill()
}

const count = (status) => results.filter((r) => r.status === status).length
const verdict = count('FAIL') ? 'FAILED' : count('UNVERIFIED') ? 'INCOMPLETE' : 'PASSED'
const title = `${ENGINE} at ${BASE_PATH}: ${verdict} (${count('PASS')} passed, ${count('FAIL')} failed, ${count('UNVERIFIED')} unverified)`
for (const r of results) console.log(`${r.status.padEnd(10)} ${r.name}${r.detail ? `\n           ${r.detail}` : ''}`)
console.log(`\n${title}`)
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\nBrowser emulation, not a physical device.\n\n| Result | Check |\n|---|---|\n${
    results.map((r) => `| ${r.status} | ${r.name}${r.detail ? `<br>${r.detail.replaceAll('|', '\\|')}` : ''} |`).join('\n')}\n`)
}
const unverified = results.filter((r) => r.status === 'UNVERIFIED')
if (process.env.GITHUB_ACTIONS) {
  for (const r of unverified) console.log(`::warning title=UNVERIFIED in ${ENGINE}::${r.name}: ${r.detail}`)
}
const unexpected = unverified.some((r) => r.detail !== NO_MULTITOUCH)
process.exitCode = verdict === 'FAILED' ? 1 : unexpected ? 2 : 0
