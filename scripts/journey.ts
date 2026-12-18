// Clicking through the site as a person does (#712), in the installed Chrome: a clean profile (no
// extensions) and no window, so it takes no focus (--headed shows one). The first click on each
// section from the home page after a given time, with the pointer resting on it for `--hover` ms
// first; and a visit (--journey) that goes through sections and their pages at a
// given pace. Each click: its Event Timing duration (input to the next frame), when its page was
// shown (the last frame that added content, within the click's settling), the longest task, rule runs.
//   npm run perf:journey -- --base https://semblance.dev --runs 3 --waits 0,2000,10000 --hover 150
//   npm run perf:journey -- --journey --pace 1500 --json out.json   # the local static build (dist/)
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { createGzip } from 'node:zlib'
import { chromium, type Page } from 'playwright-core'

const args = process.argv.slice(2)
const opt = (n: string, d?: string) => (args.includes('--' + n) ? args[args.indexOf('--' + n) + 1] : d)
const has = (n: string) => args.includes('--' + n)
const runs = Number(opt('runs', '3')), hover = Number(opt('hover', '150')), pace = Number(opt('pace', '1500'))
const waits = opt('waits', '0,2000,10000')!.split(',').map(Number)
const targets = opt('targets', 'Docs,Components,Reference,Examples,Changes')!.split(',')
const throttle = Number(opt('throttle', '1')), query = opt('query', '')!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }
let base = opt('base')
let server: ReturnType<typeof createServer> | undefined
if (!base) {
  const root = resolve(opt('dist', 'dist')!)
  server = createServer((req, res) => {
    let file = join(root, decodeURIComponent(new URL(req.url!, 'http://x').pathname))
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!file.startsWith(root) || !existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=600', 'content-encoding': 'gzip' })
    createReadStream(file).pipe(createGzip()).pipe(res)
  })
  await new Promise<void>((ok) => server!.listen(0, ok))
  base = `http://localhost:${(server.address() as { port: number }).port}`
}

function probe() {
  const S = ((window as any).__j = { ev: [] as any[], long: [] as any[], turns: [] as any[], shown: 0 })
  const ob = (type: string, f: (e: any) => void, x = {}) => new PerformanceObserver((l) => l.getEntries().forEach(f)).observe({ type, buffered: true, ...x } as any)
  ob('event', (e) => e.interactionId && S.ev.push({ n: e.name, s: e.startTime, d: e.duration }), { durationThreshold: 16 })
  ob('longtask', (e) => S.long.push({ s: e.startTime, d: e.duration }))
  ob('mark', (e) => e.name === 'sem:turn' && S.turns.push({ t: e.startTime, runs: e.detail?.runs ?? 0 }))
  addEventListener('pointerdown', (e) => ((S as any).down = e.timeStamp), true)
  addEventListener('click', (e) => ((S as any).click = e.timeStamp), true)
  // Content that came into view: elements added with a real box.
  new MutationObserver((rs) => {
    if (!rs.some((r) => r.type === 'attributes' || [...r.addedNodes].some((n) => n.nodeType === 1))) return
    const els = rs.flatMap((r) => (r.type === 'attributes' ? [r.target] : [...r.addedNodes])).filter((n) => n.nodeType === 1).slice(0, 300) as Element[]
    requestAnimationFrame(() => {
      if (els.some((el) => { if (el.closest('[data-sem-c=status-bar]')) return false; const b = el.getBoundingClientRect(); return b.width * b.height > 60000 && b.top < innerHeight && b.bottom > 0 })) S.shown = performance.now()
    })
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style'] })
}

interface Row { what: string; inp: number; shown: number; task: number; runs: number; before: number }
async function clickOn(page: Page, what: string, sel: ReturnType<Page['locator']>): Promise<Row> {
  await sel.scrollIntoViewIfNeeded()
  const b = (await sel.boundingBox())!
  const x = b.x + b.width / 2, y = b.y + b.height / 2
  const t = await page.evaluate(() => performance.now())
  await page.mouse.move(x, y + 60)
  await page.mouse.move(x, y, { steps: 4 })
  await sleep(hover)
  await page.mouse.down()
  await sleep(40)
  await page.mouse.up()
  await sleep(pace)
  return page.evaluate(({ what, t }) => {
    const S = (window as any).__j
    const down = S.down, click = S.click
    const ev = S.ev.filter((e: any) => e.s >= down - 1)
    const from = click
    const long = S.long.filter((l: any) => l.s + l.d > from && l.s < from + Math.max(50, S.shown - from))
    return {
      what, inp: Math.max(0, ...ev.map((e: any) => e.d)), shown: S.shown > from ? S.shown - from : 0,
      task: Math.max(0, ...long.map((l: any) => l.d)), runs: S.turns.filter((x: any) => x.t >= from - 1).reduce((n: number, x: any) => n + x.runs, 0),
      before: Math.max(0, ...S.long.filter((l: any) => l.s >= t && l.s < from).map((l: any) => l.d)),
    }
  }, { what, t })
}
const navButton = (page: Page, label: string) => page.locator('[data-sem-c=segmented][aria-label="Page"]').getByRole('button', { name: label, exact: true })
const listButton = (page: Page, i: number) => page.locator('[data-sem-c=nav-list]').filter({ visible: true }).first().getByRole('button').nth(i)

const browser = await chromium.launch({ channel: 'chrome', headless: !has('headed') })
console.error('Chrome', browser.version(), base)
async function visit(path = '/') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
  await context.addInitScript({ content: `globalThis.__name ??= (f) => f;(${probe})()` })
  const page = await context.newPage()
  if (throttle > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle })
  await page.goto(base + path + query)
  await page.waitForFunction(() => performance.getEntriesByName('sem:ready').length > 0)
  return { context, page }
}
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) }
const out: Record<string, Row[]> = {}
const extra: any[] = []
if (has('journey')) {
  for (let r = 0; r < runs; r++) {
    const { context, page } = await visit()
    await sleep(Number(opt('wait', '2000')))
    const step = async (label: string, loc: ReturnType<Page['locator']>) => (out[label] ??= []).push(await clickOn(page, label, loc))
    const go = async (section: string, picks: number[]) => {
      await step(section, navButton(page, section))
      for (const i of picks) await step(`${section} #${i}`, listButton(page, i))
    }
    await go('Docs', [1, 2, 5]); await go('Components', [1, 2, 7]); await go('Examples', [1, 2, 6, 12]); await go('Reference', []); await go('Changes', []); await go('Home', [])
    extra.push(await page.evaluate(() => ({ heap: Math.round((performance as any).memory.usedJSHeapSize / 2 ** 20), blocking: Math.round((window as any).__j.long.reduce((n: number, l: any) => n + Math.max(0, l.d - 50), 0)) })))
    await context.close()
  }
} else
  for (const wait of waits) for (const t of targets) for (let r = 0; r < runs; r++) {
    const { context, page } = await visit()
    await sleep(wait)
    ;(out[`${t} @${wait}`] ??= []).push(await clickOn(page, t, navButton(page, t)))
    await context.close()
  }
await browser.close()
server?.close()
console.log('| click | input→paint | shown | longest task | runs | task before click |\n|---|---:|---:|---:|---:|---:|')
for (const [k, rows] of Object.entries(out)) console.log(`| ${k} | ${median(rows.map((r) => r.inp))} | ${median(rows.map((r) => r.shown))} | ${median(rows.map((r) => r.task))} | ${median(rows.map((r) => r.runs))} | ${median(rows.map((r) => r.before))} |`)
const all = Object.values(out).map((r) => median(r.map((x) => Math.max(x.inp, x.shown)))).sort((a, b) => a - b)
console.log(`sum ${all.reduce((a, b) => a + b, 0)} · median ${median(all)} · worst ${all.at(-1)}${extra.length ? ' · ' + JSON.stringify(extra) : ''}`)
if (opt('json')) writeFileSync(opt('json')!, JSON.stringify({ base, out, extra }, null, 1))
