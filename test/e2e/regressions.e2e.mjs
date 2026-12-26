/**
 * Browser regressions for map interaction, damaged data and export. Same
 * approach as planner.e2e.mjs: the built app, with BRouter and tiles stubbed.
 */
import { chromium } from 'playwright'
import lz from 'lz-string'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const PORT = 4174
// Must match the build. The preview redirects "/", which would hide a mismatch.
const BASE = new URL(process.env.VITE_BASE || '/', `http://localhost:${PORT}/`).href
const STYLE = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#12333f' } }] }

const MESSAGES_HEADER = ['Longitude','Latitude','Elevation','Distance','CostPerKm','ElevCost','TurnCost','NodeCost','InitialCost','WayTags','NodeTags','Time','Energy']

const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' })
let browser

/** Straight lines through the requested points, answering however `state` says. */
function answer(url, state) {
  if (state.mode === 'fail') return { status: 400, body: 'target island detected for section 0' }
  const points = url.searchParams.get('lonlats').split('|').map((p) => p.split(',').map(Number))
  const line = points.slice(1).flatMap((b, i) => Array.from({ length: 40 }, (_, k) =>
    [points[i][0] + (b[0] - points[i][0]) * k / 40, points[i][1] + (b[1] - points[i][1]) * k / 40, 100]))
  line.push([...points.at(-1), 100])
  const metres = line.slice(1).reduce((n, b, i) => n + Math.hypot((b[0] - line[i][0]) * 75000, (b[1] - line[i][1]) * 111320), 0)
  const speed = Number(url.searchParams.get('profile:maxSpeed') ?? 80)
  return { json: { type: 'FeatureCollection', features: [{ geometry: { type: 'LineString', coordinates: line },
    properties: { 'track-length': String(Math.round(metres)), 'total-time': String(Math.round(metres / speed * 3.6)),
      messages: [MESSAGES_HEADER, MESSAGES_HEADER.map((column) => ({ Distance: String(Math.round(metres)), WayTags: 'highway=secondary surface=gravel' }[column] ?? '0'))] } }] } }
}

async function open(hash = '', init) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  const state = { mode: 'ok', delay: 0, gets: [], errors: [] }
  page.on('pageerror', (e) => state.errors.push(e.message))
  if (init) await page.addInitScript(init)
  await page.route('**/styles/liberty*', (r) => r.fulfill({ json: STYLE }))
  await page.route('**/brouter**', async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ json: { profileid: 'custom_e2e' } })
    const url = new URL(r.request().url())
    state.gets.push(url)
    if (state.delay) await sleep(state.delay)
    // A superseded request may already be gone.
    return r.fulfill(answer(url, state)).catch(() => {})
  })
  await page.goto(BASE + hash)
  await page.waitForSelector('.maplibregl-canvas', { timeout: 10_000 }).catch(() => {})
  await page.waitForTimeout(800)
  return { page, state, close: () => context.close() }
}
const link = (w, n) => '#r=' + lz.compressToEncodedURIComponent(JSON.stringify({ v: 1, w, c: [70, 65, 0, 2, 0, 11], ...(n ? { n } : {}) }))
const names = (page) => page.locator('.waypoints__name').allTextContents()
const colours = (page) => page.locator('.maplibregl-marker').evaluateAll((all) => all.map((m) => [m.dataset.colour, m.title.split(' —')[0]]))
/** Where on screen the marker points, i.e. its tip. */
async function tip(page, title) {
  const box = await page.locator(`.maplibregl-marker[title^="${title} "]`).boundingBox()
  return [box.x + box.width / 2, box.y + box.height - 7]
}
async function drag(page, [x, y], dy) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(200)
}
const middle = ([a, b], [c, d]) => [(a + c) / 2, (b + d) / 2]
const routed = (page) => page.waitForSelector('.stat', { timeout: 10_000 }).then(() => page.waitForTimeout(700))
const LINE = [1000000, 4700000, 20000, 0]
const GREEN = '#2a9d8f', BLUE = '#457b9d', RED = '#e63946'

const cases = {
  async 'markers show their current role and ignore clicks'() {
    const { page, state, close } = await open()
    for (const [x, y] of [[600, 300], [800, 300], [1000, 500]]) { await page.mouse.click(x, y); await page.waitForTimeout(150) }
    await routed(page)
    // A recoloured marker is a new element, so DOM order is not riding order.
    assert.deepEqual((await colours(page)).sort(), [[GREEN, 'Start'], [BLUE, 'Via 1'], [RED, 'Finish']].sort())
    const box = await page.locator('.maplibregl-marker[title^="Via 1"]').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + 12)
    await page.waitForTimeout(300)
    assert.equal((await names(page)).length, 3)
    assert.deepEqual(state.errors, [])
    await close()
  },
  async 'dragging a loop line inserts into the grabbed leg'() {
    const { page, close } = await open(link([1000000, 4700000, 20000, 0, 0, 20000, -20000, -20000], ['Start', 'A', 'B', 'Finish']))
    await routed(page)
    // Start sits under Finish, and the first leg runs from there to A.
    await drag(page, middle(await tip(page, 'Finish'), await tip(page, 'A')), 40)
    assert.deepEqual(await names(page), ['Start', 'Via 1', 'A', 'B', 'Finish'])
    await close()
  },
  async 'a press without movement leaves the route alone, and a marker drag only moves the marker'() {
    const { page, close } = await open(link(LINE))
    await routed(page)
    await page.mouse.click(...middle(await tip(page, 'Start'), await tip(page, 'Finish')))
    await page.waitForTimeout(300)
    assert.equal((await names(page)).length, 2)
    const before = await page.locator('.waypoints__coords').last().textContent()
    await drag(page, await tip(page, 'Finish'), 60)
    assert.equal((await names(page)).length, 2)
    assert.notEqual(await page.locator('.waypoints__coords').last().textContent(), before)
    await close()
  },
  async 'damaged links and saved routes do not take the app down'() {
    const stored = JSON.stringify([null, { id: 'a', name: 'x' }])
    for (const [hash, init] of [
      [link([2400000, 57000000, 1, 1])], [link(['x', 1, 2, 3])],
      ['', `localStorage.setItem('motorcycle-planner:routes:v1', ${JSON.stringify(stored)})`],
    ]) {
      const { page, state, close } = await open(hash, init)
      assert.equal(await page.locator('.sidebar').count(), 1)
      assert.deepEqual(state.errors, [])
      await close()
    }
  },
  async 'export waits for a route that matches the plan'() {
    const { page, state, close } = await open()
    const gpx = page.getByRole('button', { name: 'Export GPX' })
    state.delay = 1500
    await page.mouse.click(600, 300); await page.waitForTimeout(100); await page.mouse.click(900, 400)
    await page.waitForTimeout(700)
    assert.ok(await gpx.isDisabled(), 'while routing')
    await routed(page)
    assert.ok(await gpx.isEnabled(), 'once routed')
    const [file] = await Promise.all([page.waitForEvent('download'), gpx.click()])
    assert.match(await readFile(await file.path(), 'utf8'), /<trkpt/)
    state.delay = 0
    state.mode = 'fail'
    await page.getByRole('button', { name: 'Touring' }).click()
    await page.waitForSelector('.panel--error')
    assert.ok(await gpx.isDisabled(), 'after a failure')
    await close()
  },
  async 'a saved loop keeps its heading, and discarding a search restores the route'() {
    const { page, state, close } = await open()
    const exportGpx = page.getByRole('button', { name: 'Export GPX' })
    await page.mouse.click(700, 400)
    await page.waitForTimeout(500)
    await page.getByRole('button', { name: /Generate round trip/ }).click()
    await page.waitForSelector('.candidates li')
    await page.getByRole('button', { name: /^Generate round trip$/ }).waitFor()
    assert.ok(await exportGpx.isDisabled(), 'while candidates are unselected')
    // Curvy asks for no unpaved road and the stub is all gravel.
    assert.match(await page.locator('.candidates li').first().textContent(), /100% unpaved.*More unpaved road than you asked for/)
    await page.locator('.candidates li button').first().click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const before = state.gets.length
    // Reload, so the answer cannot come from the in-memory route cache.
    await page.reload()
    await page.locator('.saved__load').click()
    await routed(page)
    const heading = state.gets[before].searchParams.get('heading')
    assert.ok(heading && state.gets.slice(0, before).some((u) => u.searchParams.get('heading') === heading))

    await page.getByRole('button', { name: 'Touring' }).click()
    await page.getByRole('button', { name: /Generate round trip/ }).click()
    await page.waitForTimeout(100)
    await page.getByRole('button', { name: /Cancel generation|Discard suggestions/ }).first().click()
    await routed(page)
    assert.ok(await exportGpx.isEnabled())
    await close()
  },
  async 'full storage still routes and admits the save failed'() {
    const { page, close } = await open(link(LINE), `Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }`)
    await routed(page)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    assert.ok(await page.getByText('would not store the route').isVisible())
    await close()
  },
  async 'a 2,000 km route is analysed'() {
    const { page, close } = await open(link([0, 4500000, 2600000, 0]))
    await routed(page)
    assert.match(await page.locator('.stat__value').first().textContent(), /^19\d\d km$|^2\d\d\d km$/)
    assert.equal(await page.locator('.elevation__line').count(), 1)
    await close()
  },
}

try {
  for (let i = 0; ; i++) {
    if (await fetch(BASE).then((r) => r.ok, () => false)) break
    if (i > 40) throw new Error('vite preview did not start — run `npm run build` first')
    await sleep(250)
  }
  browser = await chromium.launch(process.env.PLAYWRIGHT_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
    : process.platform === 'win32' ? { channel: 'msedge' } : {})
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run()
      console.log('ok  ', name)
    } catch (err) {
      console.error('FAIL', name, '\n', err)
      process.exitCode = 1
    }
  }
} finally {
  await browser?.close()
  preview.kill()
}
