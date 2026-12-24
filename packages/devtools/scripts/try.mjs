// The built extension in a real Chromium, on a page: whether its panel finds the apps there.
//   node packages/devtools/scripts/try.mjs <chrome for testing> <a built site's directory, or a URL>
// (Branded Chrome no longer loads an unpacked extension from the command line.) It prints the apps
// exposed, searches with the debugger when none is, and exits 1 when the panel shows no app.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const [chrome, where] = process.argv.slice(2)
const extension = resolve(import.meta.dirname, '../dist')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml' }
let url = where
if (!/^https?:/.test(where)) {
  const server = createServer((q, r) => {
    let p = join(where, new URL(q.url, 'http://x').pathname)
    if (p.endsWith('/')) p += 'index.html'
    if (!existsSync(p)) return r.writeHead(404).end()
    r.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' })
    r.end(readFileSync(p))
  })
  await new Promise((ok) => server.listen(0, ok))
  url = `http://localhost:${server.address().port}/`
}
const profile = mkdtempSync(join(tmpdir(), 'semblance-devtools-'))
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--auto-open-devtools-for-tabs', '--window-size=1400,1000', url], { stdio: ['ignore', 'ignore', 'pipe'] })
const finish = (code) => {
  browser.once('exit', () => {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    process.exit(code)
  })
  browser.kill()
}
setTimeout(() => (console.log('no answer in 60 s'), finish(2)), 60_000).unref()

const address = await new Promise((ok) => {
  let said = ''
  browser.stderr.on('data', (d) => {
    const m = /listening on (ws:\S+)/.exec((said += d))
    if (m) ok(m[1])
  })
})
const socket = new WebSocket(address)
await new Promise((ok) => socket.addEventListener('open', ok))
let id = 0
const waiting = new Map()
socket.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  waiting.get(m.id)?.(m.result ?? {})
  waiting.delete(m.id)
})
const send = (method, params = {}, sessionId) => new Promise((ok) => (waiting.set(++id, ok), socket.send(JSON.stringify({ id, method, params, sessionId }))))
const until = async (f, tries = 60) => {
  for (let i = 0; i < tries; i++) {
    const v = await f()
    if (v) return v
    await new Promise((r) => setTimeout(r, 300))
  }
}
/** Evaluate in the first page or frame whose address passes: a tab and a worker have addresses too, and no document. */
const target = async (is) => {
  const t = await until(async () => (await send('Target.getTargets', { filter: [{}] })).targetInfos.find((t) => (t.type === 'page' || t.type === 'iframe') && is(t.url)))
  if (!t) return console.log('a page did not open'), finish(1), new Promise(() => {})
  const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })
  return async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result?.value
}

const page = await target((u) => u.startsWith(url))
const front = await target((u) => u.startsWith('devtools://'))
await until(() => page(`performance.getEntriesByType('mark').some((m) => /interactive/.test(m.name)) || document.readyState === 'complete'`))
await until(() => front(`(async () => { const { InspectorView } = (await import('./ui/legacy/legacy.js')).InspectorView; const v = InspectorView.instance(); const t = v.tabbedPane.tabs.find((t) => t.title.includes('Semblance')); if (t) await v.showPanel(t.id); return !!t })()`))
const panel = await target((u) => u.includes('panel.html'))
const click = (selector, text) => panel(`(() => { const b = [...document.querySelectorAll('${selector}')].find((b) => b.textContent.includes('${text}')); b?.click(); return !!b })()`)
const registered = () => page(`JSON.stringify([...(globalThis[Symbol.for('semblance.devtools')]?.apps ?? [])].map(([id, a]) => id + ' ' + a.root))`)

const shows = () => panel(`!!document.querySelector('[role=tree]')`)
if (await until(shows, 25)) console.log('exposed by the page')
else {
  const t = Date.now()
  console.log('not exposed; searching:', await click('button', 'Find it with the debugger'))
  if (await until(shows, 40)) console.log(`found by the debugger in ${Date.now() - t} ms`)
}
// Live examples are built once they are in view.
await page(`document.querySelector('[data-sem-c=live-example]')?.scrollIntoView()`)
await new Promise((r) => setTimeout(r, 6000))
console.log('apps:', await registered())
console.log('picker:', await panel(`JSON.stringify([...document.querySelectorAll('option')].map((o) => o.textContent))`))
finish((await shows()) ? 0 : 1)
