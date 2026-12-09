// Every combination docs/SSR.md calls supported ("Supported combinations") works (#624): content
// trusted or authored, mounted in place or in a shadow root, over an empty element or over HTML a
// server rendered. Server rendering with `isolate: 'shadow'` once ignored every event with no test
// to say so (#601). The table is read from the docs, so a combination claimed there runs here.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { readPolicy } from '../src/safety.ts'
import { renderDocument } from '../src/server/document.ts'
import { renderToString } from '../src/server/render.ts'
import { CAPTURE_SCRIPT, SSR_ATTRIBUTE } from '../src/web/takeover.ts'
import { mount, type MountedApp } from '../src/web/mount.ts'
import { pageHost } from './harness.ts'

const HELLO = 'https://example.org/hello#'
const hello = ['app.ttl', 'tally.ttl'].map((f) => readFileSync(new URL(`../examples/hello/${f}`, import.meta.url), 'utf8'))
const TEMPLATE = '<!doctype html><html><head></head><body><div id="app"></div></body></html>'

interface Row {
  content: 'trusted' | 'authored'
  isolate: 'none' | 'shadow'
  serverRendered: boolean
}

/** The rows of docs/SSR.md's "Supported combinations" table; a value this test cannot build fails it. */
function supported(): Row[] {
  const md = readFileSync(new URL('../docs/SSR.md', import.meta.url), 'utf8')
  const section = md.split(/^## Supported combinations$/m)[1]?.split(/^## /m)[0] ?? ''
  const rows = section.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).slice(1)
  return rows.map((line) => {
    const [content, isolate, server] = line.split('|').slice(1, -1).map((c) => c.trim().split(/\s/)[0]!)
    if (content !== 'trusted' && content !== 'authored') throw new Error(`docs/SSR.md: content "${content}" has no test here`)
    if (isolate !== 'none' && isolate !== 'shadow') throw new Error(`docs/SSR.md: isolate "${isolate}" has no test here`)
    if (server !== 'yes' && server !== 'no') throw new Error(`docs/SSR.md: server-rendered "${server}" has no test here`)
    return { content, isolate, serverRendered: server === 'yes' }
  })
}

const apps: MountedApp[] = []
afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { __semblanceKept?: unknown }).__semblanceKept
})

/** The page as the server sends it for a row: the rendered document, or the bare template. */
async function page(row: Row) {
  if (!row.serverRendered) return TEMPLATE
  const store = loadStore('wat', ...hello)
  const trusted = loadStore('wat')
  const authored = row.content === 'authored' ? { policy: readPolicy(trusted), trusted, onRefused: () => {} } : {}
  const r = await renderToString({ store, root: HELLO + 'page', ...authored })
  r.runtime.dispose()
  store.dispose?.()
  trusted.dispose?.()
  const html = renderDocument(TEMPLATE, r)
  expect(html).toContain(SSR_ATTRIBUTE)
  return html
}

describe('supported combinations (docs/SSR.md)', () => {
  const rows = supported()

  it('the table lists every combination of its columns', () => {
    expect(rows).toHaveLength(8)
    expect(new Set(rows.map((r) => JSON.stringify(r))).size).toBe(rows.length)
  })

  it.each(rows.map((r) => [`${r.content}, isolate ${r.isolate}, ${r.serverRendered ? 'server-rendered' : 'not server-rendered'}`, r] as const))('%s: renders, answers a click, leaves nothing of the server behind', async (_name, row) => {
    const { window, element } = pageHost(await page(row))
    // The capture script, as a server-rendered page runs it before the client: listening on the
    // window in the capture phase (an event in a shadow root reaches it retargeted to the host).
    const capture = { listening: 0 }
    if (row.serverRendered) {
      new Function('addEventListener', 'removeEventListener', 'Element', CAPTURE_SCRIPT)(
        (n: string, h: EventListener) => (capture.listening++, element.addEventListener(n, h, true)),
        (n: string, h: EventListener) => (capture.listening--, element.removeEventListener(n, h, true)),
        window.Element,
      )
      expect(capture.listening).toBeGreaterThan(0)
    }
    const app = await mount(element, {
      root: HELLO + 'page',
      ...(row.content === 'authored' ? { authored: hello } : { graphs: hello }),
      ...(row.isolate === 'shadow' ? { isolate: 'shadow' as const } : {}),
      store: 'wat',
      files: false,
      fullscreen: false,
    })
    apps.push(app)
    // In a shadow root, the box it renders into; otherwise the element itself.
    const scope = (row.isolate === 'shadow' ? element.shadowRoot?.firstElementChild : element) as Element
    expect(scope, 'mounted where the row says').toBeTruthy()
    expect(scope.textContent).toContain('0 cups')
    // Nothing of the server's copy is left: no region waits for a takeover, and the capture stopped.
    expect(element.ownerDocument.querySelector(`[${SSR_ATTRIBUTE}]`)).toBeNull()
    expect(capture.listening).toBe(0)
    expect((globalThis as { __semblanceKept?: unknown }).__semblanceKept).toBeUndefined()
    if (row.isolate === 'shadow') expect(element.children).toHaveLength(0)
    // A click on the host (what a window listener sees of one in a shadow root) goes on.
    const atHost = new window.Event('click', { bubbles: true, cancelable: true })
    element.dispatchEvent(atHost)
    expect(atHost.defaultPrevented).toBe(false)
    scope.querySelector('button')!.dispatchEvent(new window.Event('click', { bubbles: true, composed: true }))
    expect(scope.textContent).toContain('1 cups')
  })
})
