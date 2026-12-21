import type { Quad } from '@rdfjs/types'
import { parseHTML } from 'linkedom'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadStore, loadStoreOf, ontologyFiles } from '../src/node/load.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSite, namedGraphs, pageGraphs, renderPages, renderSite, siteRoutes } from '../src/node/site.ts'
import { Navigation, setBase } from '../src/navigation.ts'
import { MOD, NS } from '../src/ns.ts'
import { DomRenderer } from '../src/render/dom.ts'
import { parseTurtle, Runtime } from '../src/runtime.ts'
import { renderDocument } from '../src/server/document.ts'
import { encodePageGraphs, graphIndex, placedGraphs } from '../src/server/page-graphs.ts'
import type { Site } from '../src/server/site.ts'
import { graphLanguages } from '../src/server/render.ts'
import { sourceQuads } from '../src/sources.ts'
import { loadAhead, PageGraphs } from '../src/web/page-graphs.ts'
import { type PageGraphsIndex, takeOver } from '../src/web/takeover.ts'
import { prepareSite, ROOT, siteLayers, siteSources, UI } from '../demo/site.ts'

// Graphs loaded when a page needs them (#553, docs/RETENTION.md §6.5): a page rendered beforehand is
// taken over with the graphs it names, and no others are loaded until something shown needs them.
// Every page reached by a click, the command palette, the Reference and the tools window opened on a
// page are what a client with every graph shows, and only what they need is loaded.

/** Pages that show what is read over the whole graph: every component class, every shortcut, a query's results (#721). */
const OVER_THE_GRAPH = ['/components/data/', '/components/layers/', '/components/inspection/']

const TEMPLATE = '<!doctype html><html lang="en"><head><title>t</title></head><body><div id="app"></div></body></html>'
const config = new URL('../semblance.config.ts', import.meta.url).pathname

let site: Site
let named: Record<string, string>
let names: string[]
/** The build's index: what each page names (for the pages a case asks about), and what a node placed needs. */
let index: PageGraphsIndex
const pages: Record<string, string[]> = {}

/** A client up to its first render, with the graphs `only` names, or every graph. */
async function client(url: string, only?: string[]) {
  const site_ = await namedGraphs(site)
  const graphs = Object.entries(site_).filter(([n]) => !only || only.includes(n)).map(([, t]) => t)
  const store = only ? loadStoreOf('wat', only, ...graphs) : loadStore('wat', ...graphs)
  site.setup?.(store, { single: false, ...(only && { graphs: new Set(only) }) })
  setBase(store, '/')
  const u = new URL(url, 'https://semblance.test/')
  await new Navigation(store, { root: ROOT, location: { pathname: u.pathname, search: u.search, hash: u.hash }, history: { pushState() {}, replaceState() {} }, events: new EventTarget(), links: new EventTarget() }).restore()
  prepareSite(store, { kind: 'wat', prefer: 'sparql', compile: 'off' })
  const runtime = new Runtime(store)
  const errors: string[] = []
  const screen = runtime.project({ modality: MOD.Screen, layers: siteLayers(store), prefer: 'sparql', provenance: 'onDemand', languages: graphLanguages(store, ROOT), name: 'screen', roots: [ROOT] }, (e) => errors.push(e.message))
  const { document } = parseHTML(TEMPLATE)
  const host = document.getElementById('app')!
  const renderer = new DomRenderer(screen.index, host, ROOT)
  return { store, runtime, screen, errors, renderer, host }
}
type Client = Awaited<ReturnType<typeof client>>

/** The graphs a page names (Site.pageGraphs), as the build finds them. */
async function named_(url: string): Promise<string[] | undefined> {
  if (url in pages) return pages[url]
  const server = await renderSite(site, url)
  const only = await pageGraphs(site, url, server.html, { base: '/' })
  server.runtime.dispose()
  if (only) pages[url] = only
  return only
}

/** A client of a page rendered beforehand, with the graphs it names, loading the rest as it needs them. */
async function takenOver(url: string) {
  const server = await renderSite(site, url)
  const only = await pageGraphs(site, url, server.html, { base: '/' })
  expect(only).toBeDefined()
  const page = renderDocument(TEMPLATE, server)
  server.runtime.dispose()
  const c = await client(url, only)
  const { document } = parseHTML(page)
  const host = document.getElementById('app')!
  for (const area of host.querySelectorAll('textarea')) area.textContent = area.textContent!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  const renderer = new DomRenderer(c.screen.index, host, ROOT)
  takeOver(renderer)
  renderer.flush()
  let path = url
  const nav = new Navigation(c.store, { root: ROOT, location: { pathname: url, search: '', hash: '' }, history: { pushState() {}, replaceState() {} }, events: new EventTarget(), links: new EventTarget() })
  const graphs = new PageGraphs({
    names,
    loaded: only!,
    read: (n) => [...parseTurtle(named[n]!, c.store.factory), ...sourceQuads(c.store.factory, siteSources(n.startsWith('demo/gallery/') ? { [n]: named[n]! } : {}))],
    fetch: async () => {},
    path: () => path,
    inPlaceOf: (p) => nav.inPlaceOf(p),
    shown: (n) => c.screen.index.isShown(c.screen.index.rootOf(n) ?? n, new Set([ROOT])),
  })
  graphs.attach(c.runtime)
  graphs.useIndex(index)
  return { ...c, renderer, host, graphs, go: (to: string) => void (path = to) }
}

/** Idle time: everything idle time may evaluate is evaluated. */
function idle(c: { runtime: Runtime; renderer: DomRenderer }) {
  while (c.runtime.warm(20));
  c.runtime.refresh()
  while (c.runtime.warm(20));
  c.renderer.flush()
}

/** A change as a person's would make it, then what the host does before it patches the page. */
function change(c: Awaited<ReturnType<typeof takenOver>>, add: Quad[], remove: Quad[]) {
  c.runtime.apply({ add, remove })
  c.graphs.settle()
  c.renderer.flush()
}

/** What the app states about where we are, as a click into the page `to` has it state. */
function follow(c: Awaited<ReturnType<typeof takenOver>>, to: Client, url: string) {
  const app = c.store.factory.namedNode(UI + 'app')
  const dg = c.store.factory.defaultGraph()
  const here = c.store.match(app, null, null, dg)
  const there = to.store.match(app, null, null, dg)
  const key = (q: Quad) => q.predicate.value + ' ' + q.object.termType + ' ' + q.object.value
  const have = new Set(here.map(key))
  const want = new Set(there.map(key))
  c.go(url)
  change(
    c,
    there.filter((q) => !have.has(key(q))),
    here.filter((q) => !want.has(key(q))),
  )
}

const set = (c: Client, s: string, p: string, o: Quad['object']) => {
  const f = c.store.factory
  return { add: [f.quad(f.namedNode(s), f.namedNode(p), o)], remove: c.store.match(f.namedNode(s), f.namedNode(p), null, f.defaultGraph()) }
}
const yes = (c: Client) => c.store.factory.literal('true', c.store.factory.namedNode(NS.xsd + 'boolean'))

/**
 * One line per element and text shown: its place and its attributes (the status bar counts
 * interactions; what a live example's sandbox shows, in its screen, text and data slots, comes from a
 * store of its own, built by its client, and only a page rendered beforehand has it before then).
 */
function shown(host: Element): string[] {
  const out: string[] = []
  const walk = (n: Element, path: string) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) {
        if (c.textContent!.trim()) out.push(`${path} ${JSON.stringify(c.textContent)}`)
        continue
      }
      const el = c as Element
      if (el.nodeType !== 1 || el.hasAttribute('hidden') || el.getAttribute('data-sem-c') === 'status-bar') continue
      const attrs = [...el.attributes].map((a) => `${a.name}=${a.value}`).sort().join(' ')
      const name = el.localName.toLowerCase()
      out.push(`${path}>${name} ${attrs}`)
      if (!/\bsem-live-(screen|text|data)\b/.test(el.getAttribute('class') ?? '')) walk(el, `${path}>${name}`)
    }
  }
  walk(host, '')
  return out
}

/** What differs between two pages, briefly ('' when they are the same). */
function difference(got: string[], want: string[]): string {
  const [g, w] = [new Set(got), new Set(want)]
  const brief = (l: string) => l.split('>').slice(-2).join('>').slice(0, 200)
  const missing = want.filter((l) => !g.has(l))
  const extra = got.filter((l) => !w.has(l))
  return missing.length || extra.length ? `${missing.length} missing, ${extra.length} extra\n${missing.slice(0, 5).map((l) => '  - ' + brief(l)).join('\n')}\n${extra.slice(0, 5).map((l) => '  + ' + brief(l)).join('\n')}` : ''
}

/** The page `url` as a client with every graph has it (after `then`, a change of its own), with `use` to compare. */
async function direct(url: string, use: (c: Client, page: string[]) => void | Promise<void>, then?: (c: Client) => { add: Quad[]; remove: Quad[] }) {
  const c = await client(url)
  c.renderer.flush()
  if (then) c.runtime.apply(then(c)), c.renderer.flush()
  idle(c)
  await use(c, shown(c.host))
  c.runtime.dispose()
}

/**
 * A turn of the event loop. test/setup.ts holds every store in a WeakRef, and a WeakRef keeps its
 * target alive until the job that made it ends: a loop of pages that only awaits promises is one job,
 * which keeps every page's store until the worker runs out of heap.
 */
const turn = () => new Promise((r) => setTimeout(r, 0))

beforeAll(async () => {
  site = await loadSite(config)
  named = { ...ontologyFiles(), ...(await namedGraphs(site)) }
  names = Object.keys(named)
  const routes = (await siteRoutes(site)).filter((r) => /^\/(examples|docs)\/[^/]+\/$/.test(r) || ['/', '/components/', '/components/overlays/', '/reference/', '/examples/', '/docs/', ...OVER_THE_GRAPH].includes(r))
  for (const r of routes) {
    await named_(r)
    await turn()
  }
  index = encodePageGraphs(pages, placedGraphs(graphIndex(named), (n) => n.startsWith('ontology/')))
}, 900_000)

describe('graphs loaded when a page needs them', () => {
  it('a page loads what it names and no more, until something shown needs more', async () => {
    const c = await takenOver('/examples/todo/')
    idle(c)
    c.graphs.settle()
    expect(c.graphs.graphs.size).toBe(pages['/examples/todo/']!.length)
    expect(c.graphs.whole).toBe(false)
    // The component styles are read by the stylesheet's compiler alone.
    expect([...c.graphs.graphs].filter((n) => n === 'ontology/theme/palette.ttl')).toEqual([])
    c.runtime.dispose()
  }, 120_000)

  it('every page reached by a click is the page loaded directly', async () => {
    const wrong: string[] = []
    const FROM = '/components/'
    for (const url of Object.keys(pages).filter((u) => u !== FROM)) {
      const c = await takenOver(FROM)
      await direct(url, (to, want) => {
        follow(c, to, url)
        idle(c)
        const diff = difference(shown(c.host), want)
        if (diff || c.errors.length) wrong.push(`${url}: ${diff} ${c.errors[0] ?? ''}`)
        // What it needs, and what was loaded first: not every graph.
        if (c.graphs.whole) wrong.push(`${url}: every graph loaded`)
      })
      c.runtime.dispose()
      await turn()
    }
    expect(wrong).toEqual([])
  }, 1_200_000)

  it.each(OVER_THE_GRAPH)('%s reads over the whole graph and names the graphs it reads, and reached by a click takes in those, not every graph (#721)', async (url) => {
    // (A page that names none needs every graph: a click on it took in all that had not come yet.)
    expect(pages[url]?.length).toBeLessThan(names.length)
    const c = await takenOver('/components/')
    await direct(url, (to, want) => {
      follow(c, to, url)
      expect(c.graphs.whole).toBe(false)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    })
    c.runtime.dispose()
  }, 300_000)

  it('the command palette opened needs every graph, and lists what a client with every graph lists', async () => {
    const c = await takenOver('/examples/todo/')
    expect(c.graphs.whole).toBe(false)
    const open = set(c, UI + 'palette', NS.c + 'open', yes(c))
    await direct('/examples/todo/', (_to, want) => {
      change(c, open.add, open.remove)
      expect(c.graphs.whole).toBe(true)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    }, (d) => set(d, UI + 'palette', NS.c + 'open', yes(d)))
    c.runtime.dispose()
  }, 300_000)

  it('the Reference, reached by a click, takes in what its page names and its term, not every graph (#714)', async () => {
    const c = await takenOver('/docs/')
    await direct('/reference/', (to, want) => {
      follow(c, to, '/reference/')
      expect(c.graphs.whole).toBe(false)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    })
    c.runtime.dispose()
  }, 300_000)

  it.each(['/reference/c:Sheet/', '/reference/sty:textStyle/', '/reference/ret:loadAhead/'])('another term chosen in the Reference (%s) takes in its own graphs, and is the page loaded directly (#714)', async (url) => {
    const c = await takenOver('/reference/')
    const before = c.graphs.graphs.size
    await direct(url, (to, want) => {
      follow(c, to, url)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
      expect(c.graphs.whole).toBe(false)
      expect(c.graphs.graphs.size).toBeGreaterThanOrEqual(before)
    })
    c.runtime.dispose()
  }, 300_000)

  it('a term page rendered in place names the Reference\'s graphs and its term\'s, and is the page with every graph (#714)', async () => {
    const out = mkdtempSync(join(tmpdir(), 'sem-714-'))
    const urls = ['/reference/', '/reference/c:Sheet/', '/reference/c:Window/', '/reference/ret:loadAhead/']
    await renderPages({ config, outDir: out, template: TEMPLATE, head: '', single: false, base: '/', routes: [urls], styles: false })
    for (const url of urls.slice(1)) {
      const html = readFileSync(join(out, ...url.split('/').filter(Boolean), 'index.html'), 'utf8')
      const meta = /<meta name="semblance-graphs" content="([^"]*)"/.exec(html)?.[1]?.split(' ')
      expect(meta, url).toBeDefined()
      expect(meta!.length).toBeLessThan(names.length)
      const full = await renderSite(site, url)
      const only = await renderSite(site, url, { graphs: new Set(meta) })
      expect(only.html === full.html, url).toBe(true)
      full.runtime.dispose(), only.runtime.dispose()
    }
    rmSync(out, { recursive: true, force: true })
  }, 600_000)

  it.each(['/', '/examples/todo/', '/docs/'])('the tools window opened on %s shows what a client with every graph shows', async (url) => {
    const c = await takenOver(url)
    const open = set(c, UI + 'tools', NS.c + 'open', yes(c))
    await direct(url, (_to, want) => {
      change(c, open.add, open.remove)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
      expect(c.graphs.whole).toBe(false)
    }, (d) => set(d, UI + 'tools', NS.c + 'open', yes(d)))
    c.runtime.dispose()
  }, 300_000)
})

describe('graphs ahead of need (ret:loadAhead, #712)', () => {
  /** Idle time without waiting: each period has time left. */
  const pace = (c: { renderer: DomRenderer }) => ({ period: async () => ({ timeRemaining: () => 50 }), flush: () => c.renderer.flush() })

  it('the site asks for every graph ahead of need', async () => {
    const c = await takenOver('/docs/')
    expect(loadAhead(c.runtime)).toBe('eager')
    c.runtime.dispose()
  }, 120_000)

  it("a choice's graphs: its page's, what its content needs, every graph for what declares ret:needs ret:AllGraphs", async () => {
    const c = await takenOver('/docs/')
    const loaded = new Set(c.graphs.graphs)
    const todo = c.graphs.ahead([UI + 'examples'], '/examples/todo/')
    expect(todo.length).toBeGreaterThan(0)
    expect(todo.filter((n) => loaded.has(n))).toEqual([])
    expect(c.graphs.ahead([UI + 'palette'], undefined)).toEqual(c.graphs.missing())
    // The Reference: its page's graphs and its term's (#714), not every graph.
    const reference = c.graphs.ahead([UI + 'reference'], '/reference/')
    expect(reference.length).toBeGreaterThan(0)
    expect(reference.length).toBeLessThan(c.graphs.missing().length)
    // The path a choice not made yet would have.
    const nav = new Navigation(c.store, { root: ROOT, location: { pathname: '/docs/', search: '', hash: '' }, history: { pushState() {}, replaceState() {} }, events: new EventTarget(), links: new EventTarget() })
    expect(nav.pathWith(UI + 'app', UI + 'page', c.store.factory.namedNode(UI + 'Reference'))).toMatch(/^\/reference\//)
    c.runtime.dispose()
  }, 120_000)

  it('a page whose graphs came ahead takes none in on the click, and is the page loaded directly', async () => {
    const c = await takenOver('/docs/')
    const took = await c.graphs.takeAhead(() => c.graphs.ahead([UI + 'examples'], '/examples/todo/'), pace(c))
    expect(took.length).toBeGreaterThan(0)
    idle(c)
    const before = c.graphs.graphs.size
    await direct('/examples/todo/', (to, want) => {
      follow(c, to, '/examples/todo/')
      expect(c.graphs.graphs.size).toBe(before)
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    })
    c.runtime.dispose()
  }, 300_000)

  it('every graph taken in ahead (ret:Eager): the Reference takes none in on the click, and is the page loaded directly', async () => {
    const c = await takenOver('/docs/')
    await c.graphs.takeAhead(() => c.graphs.missing(), pace(c))
    expect(c.graphs.whole).toBe(true)
    idle(c)
    await direct('/reference/', (to, want) => {
      follow(c, to, '/reference/')
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    })
    c.runtime.dispose()
  }, 300_000)

  it('a batch at a time, likeliest first (#713): what is asked between batches goes first, and every graph in, the Reference is the page loaded directly', async () => {
    const c = await takenOver('/docs/')
    const missing = c.graphs.missing()
    // Likeliest first: the graphs more pages name come before those fewer do.
    const likeliest = c.graphs.likeliest(missing)
    expect(new Set(likeliest)).toEqual(new Set(missing))
    const named_ = (n: string) => Object.keys(pages).filter((u) => pages[u]!.includes(n)).length
    expect(named_(likeliest[0]!)).toBeGreaterThanOrEqual(named_(likeliest.at(-1)!))
    // One batch: the first graphs, up to about 4,000 triples (or the one graph that is larger).
    const batch = () => c.graphs.takeAhead(() => c.graphs.likeliest(c.graphs.missing()), pace(c), { batch: 4000 })
    const first = await batch()
    expect(first).toEqual(likeliest.slice(0, first.length))
    expect(first.length).toBeLessThan(missing.length)
    // What anticipation asks for meanwhile goes before the next batch.
    const todo = c.graphs.ahead([UI + 'examples'], '/examples/todo/')
    const order: string[] = []
    const asked = c.graphs.takeAhead(() => todo, pace(c)).then(() => order.push('asked'))
    const second = batch().then(() => order.push('batch'))
    await Promise.all([asked, second])
    expect(order).toEqual(['asked', 'batch'])
    // And so on until every graph is in.
    while ((await batch()).length);
    expect(c.graphs.whole).toBe(true)
    idle(c)
    await direct('/reference/', (to, want) => {
      follow(c, to, '/reference/')
      idle(c)
      expect(difference(shown(c.host), want)).toBe('')
      expect(c.errors).toEqual([])
    })
    c.runtime.dispose()
  }, 300_000)

  it('every graph a batch at a time (ret:Eager): while held (pressure above Normal) none goes in, then every graph does (#713)', async () => {
    const c = await takenOver('/docs/')
    let held = true
    let waits = 0
    const before = c.graphs.graphs.size
    const every = c.graphs.takeEvery(pace(c), {
      held: () => held,
      // Pressure is Normal again after three looks.
      wait: async () => {
        expect(c.graphs.graphs.size).toBe(before)
        if (++waits === 3) held = false
      },
    })
    const took = await every
    expect(waits).toBe(3)
    expect(c.graphs.whole).toBe(true)
    expect(took.length).toBeGreaterThan(0)
    c.runtime.dispose()
  }, 300_000)

  it('a graph that cannot be fetched is skipped, and the rest come in', async () => {
    const c = await takenOver('/docs/')
    const missing = c.graphs.missing()
    // A client whose texts are not at hand: one of them fails to arrive.
    const bad = missing[0]!
    const g = new PageGraphs({
      names,
      loaded: c.graphs.graphs,
      read: (n) => (n === bad ? undefined : parseTurtle(named[n]!, c.store.factory)),
      fetch: async (ns) => (ns.includes(bad) ? Promise.reject(new Error('offline')) : undefined),
      path: () => '/docs/',
      shown: () => false,
    })
    c.graphs.attach(c.runtime)()
    g.attach(c.runtime)
    g.useIndex(index)
    const took = await g.takeAhead(() => missing.slice(0, 3), pace(c))
    expect(took).toEqual(missing.slice(1, 3))
    c.runtime.dispose()
  }, 120_000)
})
