/**
 * Phone layout, touch and base-path checks against the built app, with the
 * routing server and map style stubbed.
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
import { appendFile, mkdir } from 'node:fs/promises'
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
    return { status: 'FAIL', name, detail: err.message.split('\n').slice(0, 4).join(' ') }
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
  return { type: 'FeatureCollection', features: [{ type: 'Feature',
    properties: { 'track-length': '42000', 'filtered ascend': '50', 'total-time': '3600' },
    geometry: { type: 'LineString', coordinates } }] }
}

const preview = await startPreview()
const launcher = { chromium, webkit }[ENGINE]
const browser = await launcher.launch(
  ENGINE === 'chromium' && process.env.PLAYWRIGHT_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {})

async function open(viewport, touch = true) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const seen = { assets: [], workers: [], errors: [], blobs: 0 }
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
  await page.route('**/brouter**', (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ json: { profileid: 'custom_mobile' } })
    return r.fulfill({ json: routeBody(r.request().url()) })
  })
  await page.goto(BASE, { waitUntil: 'load' })
  return { context, page, seen }
}

const boxes = async (page) => ({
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
        const { map, panel } = await boxes(page)
        near(map.width, size.width, 'map width')
        near(map.height + panel.height, size.height, 'map plus panel height')
        near(panel.y, map.height, 'panel sits below the map')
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
        const { map } = await boxes(page)
        near(map.width, size.width, 'map width')
        near(map.height, size.height, 'map height')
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
        const { map, panel } = await boxes(page)
        near(map.height, size.height, 'map height')
        near(panel.height, size.height, 'panel height')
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
