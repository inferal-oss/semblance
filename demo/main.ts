performance.mark('sem:main')
import appGraph from './app.ttl?raw'
import { EventBus, type Handled } from '../src/behaviour/events.ts'
import { Scheduler } from '../src/behaviour/schedule.ts'
import { Clipboard } from '../src/clipboard.ts'
import { Files, type Uploader } from '../src/files.ts'
import { Fullscreen } from '../src/fullscreen.ts'
import { Islands } from '../src/foreign.ts'
import { workerThumbnails } from '../src/file-store.ts'
import { StallMonitor } from '../src/behaviour/stall.ts'
import { EX, todoReactions } from '../src/examples/todo.ts'
import { indexedDbBackend, Persistence, webStorageBackend } from '../src/persistence.ts'
import { heapCountsWasm, MemoryPressure } from '../src/retention/pressure.ts'
import { Navigation, rendererReveal, setBase, windowScroll } from '../src/navigation.ts'
import { anticipate, attachIntent } from '../src/intent.ts'
import { type IdleDeadline, whenIdle } from '../src/idle.ts'
import { NetworkCapture } from '../src/network.ts'
import { Sandboxes } from '../src/sandbox.ts'
import { compactIri, declaredPrefixes } from '../src/prefixes.ts'
import { graphLanguages } from '../src/server/render.ts'
import { indexedDeclaringGraphs, PAGE_GRAPHS_INDEX, type PageGraphsIndex, pageGraphs, serverRendered, serverStyled, takeOver } from '../src/web/takeover.ts'
import { loadAhead, PageGraphs } from '../src/web/page-graphs.ts'
import { browserFragments } from '../src/web/fragments.ts'
import { CHANGES_GRAPH, carryInFragment, type CompileMode, prepareSite, recordSiteSources, ROOT, siteLayers, siteNamedGraphs, siteSources } from './site.ts'
import { L10N, MOD, NS, SEM, STY } from '../src/ns.ts'
import type { Delta } from '../src/rdf.ts'
import { DomRenderer } from '../src/render/dom.ts'
import { parseTurtle, Runtime } from '../src/runtime.ts'
import { sourceQuads } from '../src/sources.ts'
import type { Quad } from '@rdfjs/types'
import { compileStyles } from '../src/style/compile.ts'
import { hasStore, initWeb, loadOntology, loadStoreOf, loadStoreWith, ONTOLOGY_NAMES, ontologyText, type StoreKind } from '../src/web/load.ts'
import { attachWalkthroughs } from '../src/web/walkthrough.ts'
import { markPlatform } from '../src/web/platform.ts'
import { attachConnectors } from '../src/web/connectors.ts'
import { attachSnaps } from '../src/web/snap.ts'
import { attachLightboxes } from '../src/web/lightbox.ts'
import { attachAnchoredPopups } from '../src/web/anchored-popups.ts'
import { attachSizeHandles } from '../src/web/size-handles.ts'
import { attachStickyTop } from '../src/web/sticky-top.ts'
import { attachUnmanaged, exceptionFor, readAllowed, surveyUnmanaged } from '../src/web/unmanaged.ts'
import { exposeToDevtools } from '../src/devtools.ts'
import { RenderedState } from '../src/rendered.ts'
import { RecalculationTrace } from '../src/recalculation.ts'
import { perfRunner } from './perf-runner.ts'
import { chartJs, flatpickr, leaflet, modules, tex } from './foreign.ts'
import { scriptURL } from '../src/web/trusted-types.ts'
// The workers' URLs, for Semblance's Trusted Types policy (a worker is a script sink).
import heartbeatWorker from '../src/behaviour/heartbeat.worker.ts?worker&url'
import thumbnailWorker from '../src/thumbnail.worker.ts?worker&url'

// The host: a mount point, the effects of graph state (theme on <html>,
// engine layers, store choice, URL, benchmark runs) and nothing else. The
// whole interface is the component graph in app.ttl.

const UI = 'https://semblance.dev/demo#'
const params = new URLSearchParams(location.search)
// Semblance's own WASM engine by default: the fastest store (rdf-engine/results); Hybrid
// if this build has no engine builds.
const kind = (params.get('store') ?? (hasStore('wat') ? 'wat' : 'hybrid')) as StoreKind
// SPARQL by default: the rules are queries, inspectable and portable. Function twins render the same
// HTML, faster in the browser (Rules menu, ?prefer=function); a store without SPARQL (N3) needs them.
const prefer = (kind === 'n3' ? 'function' : (params.get('prefer') ?? 'sparql')) as 'sparql' | 'function'
// Compiled queries (Semblance's engines only; rdf-engine/results/compiled.md): off, on a query's
// second run, or in idle time (?compile=off|run|idle; Tools › Engine). By default in idle time on
// the Rust engine, where it pays on whole pages, and off on WAT, where queries are too small a part
// of a page for it to.
const defaultCompile = (store: string): CompileMode => (store === 'rust' ? 'idle' : 'off')
const compileParam = ['off', 'run', 'idle'].includes(params.get('compile') ?? '') ? (params.get('compile') as CompileMode) : undefined
const compile = compileParam ?? defaultCompile(kind)

// The graphs a page rendered beforehand needs (it names them; the build checked that they render it):
// the rest load when something shown needs them (src/web/page-graphs.ts, #553). Any other page loads all.
const firstGraphs = serverRendered(document.getElementById('app')!) ? pageGraphs(document) : undefined
const wanted = (name: string) => !firstGraphs || firstGraphs.includes(name)
// The Components page: one graph per component group (demo/gallery/*.ttl), each a chunk of its own.
const galleryLoaders = Object.fromEntries(Object.entries(import.meta.glob('./gallery/*.ttl', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>).map(([p, load]) => ['demo/' + p.slice(2), load]))
// The change log (src/changes/records.ts), made from the change files and git when the site is built.
galleryLoaders[CHANGES_GRAPH] = () => import('virtual:semblance-changes').then((m) => m.default)
const galleryFiles: Record<string, string> = {}
const loadGallery = (names: string[]) => Promise.all(names.map(async (n) => void (galleryFiles[n] ??= await galleryLoaders[n]!())))
// Only the chosen store's code and WASM are loaded, and the graphs the page needs, at once.
await Promise.all([initWeb(kind, { ontology: false }), loadOntology(ONTOLOGY_NAMES.filter(wanted)), loadGallery(Object.keys(galleryLoaders).filter(wanted))])
performance.mark('sem:wasm')
const storeOptions = { compiled: compile === 'idle' ? ('idle' as const) : compile === 'run' }
const store = loadStoreOf(kind, storeOptions, ONTOLOGY_NAMES.filter(wanted), ...Object.values(siteNamedGraphs(appGraph, galleryFiles)))
performance.mark('sem:store', { detail: { graphs: firstGraphs?.length } })
// The examples show their own source, recorded as data (c:SourceText).
recordSiteSources(store, galleryFiles)
// One file is one page: where we are goes in the fragment.
if (import.meta.env.MODE === 'single') carryInFragment(store)
// Its paths start at where it is served (SEMBLANCE_BASE, else "/"), and relative URLs in its data resolve there.
else setBase(store, import.meta.env.BASE_URL.startsWith('/') ? import.meta.env.BASE_URL : '/')
// Remembered state (per:Policy nodes in the graph) is restored before the first projection.
// A choice another tab stores under a policy across tabs (per:acrossTabs) is shown here too.
const persistence = new Persistence(
  store,
  {
    [NS.per + 'Session']: webStorageBackend(sessionStorage),
    [NS.per + 'Device']: webStorageBackend(localStorage),
    [NS.per + 'Database']: indexedDbBackend(),
  },
  {
    onFollowed: () => {
      syncSettings()
      flush()
    },
  },
)
await persistence.restore().catch((e) => console.warn('[semblance] could not restore remembered state', e))
// Where we are (ui:location in app.ttl): the address over what storage kept, before the first projection too.
const navigation = new Navigation(store, { root: UI + 'shell', persistence })
await navigation.restore()
performance.mark('sem:restore')
const f = store.factory
const nn = (iri: string) => f.namedNode(iri)
const app = nn(UI + 'app')
const dg = f.defaultGraph()
const appValues = (p: string) => store.match(app, nn(p), null, dg).map((q) => q.object)

// Settings that arrive through the URL become graph state before projecting (as the build does: site.ts).
prepareSite(store, { kind, prefer, compile })

const runtime = new Runtime(store)
// The graphs that declare what the app stores come after the first page (loadDeclaring): until they
// are in and their remembered state is back, nothing sweeps storage of what no graph declares (kept
// files, remembered state, offloaded history; docs/RETENTION.md §8.11).
const graphsIn = firstGraphs ? runtime.holdGraphs() : undefined
// History the graph's retention policies let go (the change log past its bounds) goes to IndexedDB, and
// comes back on Show older or an undo past it (docs/RETENTION.md).
void runtime.retention.use(indexedDbBackend('semblance-offload'))
const enabledLayers = () => siteLayers(store)
// Each projection evaluates only what is shown under its mount root (demand-driven), in the
// graph's language (the address's): a page rendered beforehand was too. Provenance is recorded
// from when something reads it (the inspector, a card turned over), not for the first page.
const languages = graphLanguages(store, ROOT)
const screen = runtime.project({ modality: MOD.Screen, layers: enabledLayers(), prefer, provenance: 'onDemand', languages, name: 'screen', roots: [ROOT] })
const text = runtime.project({ modality: MOD.Text, prefer, provenance: 'onDemand', languages, name: 'text', roots: [EX + 'page'] })
performance.mark('sem:rules')

// The keyboard layer shows ⌘ / ⌥ glyphs on Apple platforms, Ctrl / Alt elsewhere (a page rendered
// beforehand has marked the platform in its head already).
markPlatform(document)

// A page rendered beforehand links the stylesheet the build compiled from this graph: it is not compiled again.
let css = serverStyled(document) ? undefined : compileStyles(store)
const siteCss = () => (css ??= compileStyles(store))
if (css !== undefined) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
}
performance.mark('sem:styles')

const shell = new DomRenderer(screen.index, document.getElementById('app')!, ROOT)
// A page rendered beforehand (npm run build: every address of the site) is taken over as it is:
// the projection has the same nodes, so none is created. What the visitor did meanwhile is replayed
// once everything listens (at the end).
const takeover = serverRendered(shell.host) ? takeOver(shell) : undefined
if (takeover) performance.mark('sem:adopted', { detail: { nodes: takeover.nodes, mismatches: takeover.mismatches } })
// The Text projection mounts into its slot once the slot is shown (it is evaluated on demand).
let textDom: DomRenderer | undefined
// The Layout page's c:HostSlot specimen: content the host owns (a native slider), mounted once.
function hostSlotDemo(slot: Element | undefined) {
  if (!slot || slot.firstChild) return
  const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: '100', value: '40' })
  input.setAttribute('aria-label', 'A slider the host owns')
  const output = document.createElement('output')
  output.textContent = input.value
  input.addEventListener('input', () => (output.textContent = input.value))
  const row = document.createElement('div')
  row.style.cssText = 'display: flex; gap: 0.75em; align-items: center'
  row.append(input, output)
  slot.append(row)
}

/** Build when the slot comes near the view, in idle time (at once where there is no IntersectionObserver). */
function deferUntilSeen(slot: Element, build: () => void) {
  if (!('IntersectionObserver' in window)) return build()
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      observer.disconnect()
      idle(() => build())
    },
    { rootMargin: '200px' },
  )
  observer.observe(slot)
}

// The whole ontology's text, once the rest of it (beyond what the page needed first) is fetched:
// what a live example's sandbox loads into a store of its own. And the site's stylesheet, which a
// sandbox's styles leave out: the server's, as the page links it (the store has only what pages
// shown needed, not every style).
let ontologyFetched: () => void
const wholeOntology = new Promise<void>((resolve) => (ontologyFetched = resolve))
if (!firstGraphs) ontologyFetched!()
let serverCss: string | undefined

// Every graph of the site, by name, in load order, and the triples of one whose text is at hand.
const graphNames = [...ONTOLOGY_NAMES, ...Object.keys(siteNamedGraphs(appGraph, Object.fromEntries(Object.keys(galleryLoaders).map((n) => [n, '']))))]
const graphText = (n: string) => ontologyText(n) ?? galleryFiles[n]
const readGraph = (n: string): Quad[] | undefined => {
  const text = graphText(n)
  if (text === undefined) return undefined
  const source = galleryFiles[n] !== undefined ? sourceQuads(store.factory, siteSources({ [n]: galleryFiles[n]! })) : []
  return [...parseTurtle(text, store.factory), ...source]
}
const fetchGraphs = (names: readonly string[]) => Promise.all([loadOntology(names.filter((n) => n.startsWith('ontology/'))), loadGallery(names.filter((n) => n in galleryLoaders))])
// What the page shown needs and has not got is taken in before the page is patched (patch below):
// another page's graphs, what the command palette or the Reference reads (ret:needs), what a node
// placed needs (the build's index).
const pageGraphs_ = firstGraphs
  ? new PageGraphs({
      names: graphNames,
      loaded: firstGraphs,
      read: readGraph,
      fetch: fetchGraphs,
      path: () => navigation.href()?.split(/[?#]/)[0],
      inPlaceOf: (path) => navigation.inPlaceOf(path),
      shown: (n) => screen.index.isShown(screen.index.rootOf(n) ?? n, new Set([ROOT])),
      arrived: (_names, later) => {
        // Their remembered state is restored, and idle time warms what they brought.
        void persistence.restoreAdded().then(
          () => flush(),
          (e) => console.warn('[semblance] could not restore remembered state', e),
        )
        if (later) flush()
        scheduleWarmup()
      },
    })
  : undefined
pageGraphs_?.attach(runtime)

// Live examples (c:LiveExample) run in sandboxes of their own, mounted in their slots once shown.
let sandboxes: Sandboxes | undefined
// DOM patches are timed: a hang outside every turn of the engine is blamed on them (the stall log).
let stalls: StallMonitor | undefined
const flush = () => (stalls ? stalls.rendering(patch) : patch())
const patch = () => {
  pageGraphs_?.settle()
  shell.flush()
  sandboxes?.sync()
  hostSlotDemo(shell.slot('gallery-host'))
  const slot = shell.slot('text')
  if (slot && textDom?.host !== slot) textDom = new DomRenderer(text.index, slot, EX + 'page')
  textDom?.flush()
  // What waited for this paint (sem:afterPaint: an example's walkthrough, under the example) comes after it.
  if (runtime.painted()) afterPaint()
}
let painting = false
const afterPaint = () => {
  if (painting) return
  painting = true
  requestAnimationFrame(() =>
    setTimeout(() => {
      painting = false
      runtime.afterPaint()
      flush()
    }),
  )
}
sandboxes = new Sandboxes(runtime, screen, {
  renderer: shell,
  shown: (c) => screen.index.isShown(c, new Set([UI + 'shell'])),
  flush: () => flush(),
  load: (...turtle) => loadStoreWith(kind, storeOptions, ...turtle),
  prefer,
  languages: () => [...screen.engine.languages],
  siteCss: () => serverCss ?? siteCss(),
  // Inspectable in production too, as the site is (exposeToDevtools, below).
  devtools: true,
  // Each example loads the ontology into a store of its own: built once its slot is near the view,
  // after the page has painted (an example below the fold waits until it is scrolled to), and once
  // the whole ontology's text is here (its pre-rendered HTML shows until then). It does not wait for
  // the site's own graph to take the rest in: its clicks are held until it is built.
  defer: (slot, build) => void wholeOntology.then(() => deferUntilSeen(slot, build)),
  // Its build and its mount (taking the server's rendering over) are tasks of their own.
  pace: (mount) => idle(() => mount()),
})
sandboxes.attach()
flush()
performance.mark('sem:patch', { detail: { ops: shell.ops } })
// Views that follow their queries (sem:refresh sem:NextFrame) re-run at the next frame.
runtime.onRefresh(flush)

// --- effects of graph state --------------------------------------------------------------

// The favicon is the app bar's mark as it looks now (theme, color scheme), drawn with its
// computed colors; demo/favicon.svg (npm run gen:mark) stands in until the page has rendered.
let favicon = ''
function syncFavicon() {
  const look = [store.match(nn(UI + 'shell'), nn(NS.sty + 'theme'), null)[0]?.object.value, document.documentElement.getAttribute('data-sem-color-scheme'), matchMedia('(prefers-color-scheme: dark)').matches].join(' ')
  if (look === favicon) return
  favicon = look
  requestAnimationFrame(() => {
    const mark = document.querySelector('[data-sem-c=app-bar] [data-sem-c=graph-mark]')
    if (!mark) return
    const copy = mark.cloneNode(true) as SVGSVGElement
    const live = [mark, ...mark.querySelectorAll('*')]
    ;[copy, ...copy.querySelectorAll('*')].forEach((el, i) => {
      const css = getComputedStyle(live[i]!)
      for (const p of ['stop-color', 'fill', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap']) {
        if (el.localName !== 'svg' && css.getPropertyValue(p)) el.setAttribute(p, css.getPropertyValue(p))
      }
      for (const a of [...el.attributes]) if (a.name.startsWith('data-') || a.name === 'class' || a.name === 'id' && el.localName === 'svg') el.removeAttribute(a.name)
    })
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    let link = document.querySelector<HTMLLinkElement>('link[rel=icon]')
    if (!link) document.head.append((link = Object.assign(document.createElement('link'), { rel: 'icon', type: 'image/svg+xml' })))
    link.href = 'data:image/svg+xml,' + encodeURIComponent(copy.outerHTML)
  })
}

function syncSettings() {
  const slug = (t: { value: string } | undefined) => t && store.match(nn(t.value), nn(SEM.slug), null)[0]?.object.value
  const scheme = slug(appValues(STY.colorScheme)[0])
  // Only when changed: rewriting an attribute on <html> can restyle the whole page.
  const html = document.documentElement
  if (scheme && html.getAttribute('data-sem-color-scheme') !== scheme) html.setAttribute('data-sem-color-scheme', scheme)

  const layers = enabledLayers()
  const active = new Set(screen.engine.activeRules.map((r) => r.layer).filter(Boolean))
  const known = new Set(store.match(null, nn(NS.rdf + 'type'), nn(SEM.Layer)).map((q) => q.subject.value))
  const wanted = [...layers].filter((l) => known.has(l))
  if (wanted.length !== active.size || wanted.some((l) => !active.has(l))) screen.engine.reconfigure({ layers })

  // Localization: the viewer's language is a projection setting; RTL languages flip the page.
  const language = appValues(L10N.language)[0]
  const code = language && store.match(nn(language.value), nn(L10N.code), null)[0]?.object.value
  if (code && screen.engine.languages[0] !== code) {
    screen.engine.reconfigure({ languages: [code] })
    text.engine.reconfigure({ languages: [code] })
  }
  const rtl = !!language && store.match(nn(language.value), nn(L10N.direction), nn(L10N.RTL)).length > 0
  if (html.lang !== (code ?? 'en')) html.lang = code ?? 'en'
  if (html.dir !== (rtl ? 'rtl' : 'ltr')) html.dir = rtl ? 'rtl' : 'ltr'

  const key = (p: string) => {
    const v = appValues(p)[0]
    return v && store.match(nn(v.value), nn(UI + 'key'), null)[0]?.object.value
  }
  syncFavicon()

  const nextStore = key(UI + 'store') ?? kind
  const nextRules = key(UI + 'rules') ?? prefer
  const chosenCompile = (key(UI + 'compile') ?? compile) as CompileMode
  // Another store keeps a mode chosen here (in the menu or the address), else takes its own default.
  const nextCompile = chosenCompile !== compile || compileParam ? chosenCompile : defaultCompile(nextStore)
  if (nextStore !== kind || (nextRules !== prefer && nextStore !== 'n3') || chosenCompile !== compile) {
    const search = new URLSearchParams({ store: nextStore, prefer: nextRules })
    if (nextCompile !== defaultCompile(nextStore)) search.set('compile', nextCompile)
    location.search = search.toString()
  }
  checkPerf()
}

/** Record what the last change cost in the graph (ui:stats), where c:Metrics shows it. */
function recordStats(action: string, ms: number, ruleRuns: number, domOps: number, viewRows: number) {
  writeStats({ action: f.literal(action), ms: decimal(ms), ruleRuns: integer(ruleRuns), domOps: integer(domOps), viewRows: integer(viewRows) })
}

/**
 * Observable memory: JS heap, storage, graph and DOM size. Only Chromium reports the
 * heap (performance.memory, or measureUserAgentSpecificMemory when cross-origin
 * isolated); elsewhere it says so instead of disappearing.
 */
async function recordMemory() {
  const legacy = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize
  let heap = legacy
  const measure = (performance as unknown as { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory
  if (heap === undefined && measure && crossOriginIsolated) heap = (await measure.call(performance).catch(() => undefined))?.bytes
  const estimated = (await navigator.storage?.estimate?.().catch(() => undefined))?.usage ?? 0
  let session = 0
  try {
    for (let i = 0; i < sessionStorage.length; i++) session += (sessionStorage.key(i)!.length + (sessionStorage.getItem(sessionStorage.key(i)!) ?? '').length) * 2
  } catch {}
  const storage = estimated + session
  // Chromium up to 143 counts the engine's WebAssembly memory in its heap figure (src/retention/pressure.ts): shown apart.
  const wasm = store.memoryBytes?.() ?? 0
  if (heap !== undefined && legacy !== undefined && heap >= wasm && heapCountsWasm()) heap -= wasm
  writeStats({
    heap: f.literal(heap !== undefined ? `${(heap / 1024 / 1024).toFixed(1)} MB` : 'n/a (not reported by this browser)'),
    wasm: f.literal(`${(wasm / 1024 / 1024).toFixed(1)} MB`),
    storage: decimal(storage / 1024),
    triples: integer(store.size?.() ?? store.match(null, null, null).length),
    domNodes: integer(document.getElementsByTagName('*').length),
  })
  flush()
}

const decimal = (n: number) => f.literal(n.toFixed(2), nn(NS.xsd + 'decimal'))
const integer = (n: number) => f.literal(String(n), nn(NS.xsd + 'integer'))
function writeStats(values: Record<string, Delta['add'][number]['object']>) {
  const stats = nn(UI + 'stats')
  const props = Object.keys(values).map((k) => nn(UI + k))
  apply({
    remove: props.flatMap((p) => store.match(stats, p, null, dg)),
    add: Object.entries(values).map(([k, o]) => f.quad(stats, nn(UI + k), o)),
  })
}

// --- interaction --------------------------------------------------------------------------

const apply = runtime.apply.bind(runtime)
const runs = () => screen.engine.stats.ruleRuns + text.engine.stats.ruleRuns
let mark = { t: 0, runs: 0, ops: 0, views: 0 }
runtime.apply = (delta) => {
  mark = { t: performance.now(), runs: runs(), ops: shell.ops, views: runtime.views.totals.rowsIn }
  return apply(delta)
}

// Event and reaction names in the status bar, compacted with every prefix the graph knows.
const prefixes = { ...NS, ...declaredPrefixes(store), ui: UI, ex: EX }
const short = (iri: string) => compactIri(iri, prefixes)
const bus = new EventBus(runtime, screen, { functions: todoReactions, prefer })
// Fragmented collections (the Archive example's messages) in IndexedDB (docs/RETENTION.md §9).
browserFragments(runtime, bus)
// The memory budget (ui:memoryBudget): measured in idle time; above it, hidden pages' renderings are
// evicted and history offloaded; the Memory tool shows it and simulates pressure (docs/RETENTION.md).
new MemoryPressure(runtime, { bus, onChange: () => flush() }).attach()
// Pointing at a navigation item or a tab evaluates what it would show (sem:OnIntent).
attachIntent(runtime, shell, { flush: () => flush() })
// Walkthroughs: the step in view is reported to the graph; arrows follow what it mentions.
attachWalkthroughs(document.getElementById('app')!)
// What sticks to the top (the side column, a walkthrough's diagram) sticks below the app bar as laid out.
attachStickyTop(document.getElementById('app')!)
// Connectors (a sheet's dependencies, a walkthrough's arrows, a canvas's): drawn where their ends are.
const connectors = attachConnectors(document.getElementById('app')!)
// Swiped tracks (a gallery's carousel, a lightbox): where they come to rest, and the current item in view.
attachSnaps(document.getElementById('app')!)
// Lightboxes: grown from their image and given back to it, sliding, zooming and panning.
attachLightboxes(document.getElementById('app')!)
attachAnchoredPopups(document.getElementById('app')!, node => !shell.inSlot(node))
attachSizeHandles(shell)
// Not made by Semblance (the Inspector's view): the page walked when Find is pressed, the findings in the rendered graph.
attachUnmanaged(runtime, { renderers: () => [shell, textDom], onWrite: () => flush() })
persistence.attach(runtime, { bus })
// Semblance DevTools can inspect the site, in production too (packages/devtools): it is the example
// to try the tools on, and its graph is its source, which is public.
exposeToDevtools({ root: ROOT, runtime, projection: screen, renderer: shell, bus, flush: () => flush() })
// The page's own fetches and sockets, and the events it reports, as net:Capture members.
const network = new NetworkCapture(runtime, { onWrite: () => flush() })
network.attach()
Object.assign(globalThis, { network })
// Where the components that ask for it (rnd:observes) are, and in what state: the rendered graph.
// The page is patched only when a rule that reads it derived something (most writes derive nothing).
const derived = () => screen.engine.stats.derivedAdded + screen.engine.stats.derivedRemoved + text.engine.stats.derivedAdded + text.engine.stats.derivedRemoved
let derivedBefore = derived()
const rendered = new RenderedState(runtime, shell, {
  onWrite: () => {
    if (derived() !== derivedBefore) flush()
    derivedBefore = derived()
  },
})
rendered.attach()
// Maintained views keep time on the bus's clock (their windows age with beh:at); a window that
// moved by itself patches the page like an event does.
runtime.views.clock = bus.clock
runtime.onTimer(() => {
  flush()
  scheduleWarmup()
})
// The watchdog (ui:watchdog in app.ttl): a turn over budget is suspended and the stall dialog asks
// whether to continue or stop; hangs nothing could interrupt are logged (a heartbeat worker, long tasks).
stalls = new StallMonitor(runtime, {
  watchdog: UI + 'watchdog',
  bus,
  flush: () => flush(),
  onHandled: () => {
    syncSettings()
    flush()
  },
  worker: () => new Worker(scriptURL(heartbeatWorker), { type: 'module' }),
})
stalls.attach()
stalls.observe()
// Sheets that trace recalculation are told which formulas each change re-ran.
const recalculation = new RecalculationTrace(runtime, screen)
bus.attach(shell, (h: Handled) => {
  syncSettings()
  recalculation.record()
  flush()
  scheduleWarmup()
  if (h.recorded) {
    const cost = { ms: performance.now() - mark.t, runs: runs() - mark.runs, ops: shell.ops - mark.ops, views: runtime.views.totals.rowsIn - mark.views }
    statsAfterPaint(`${short(h.type)} → ${h.reactions.map(short).join(', ')}`, cost.ms, cost.runs, cost.ops, cost.views)
  }
})
// The status bar's figures are a change of their own (a tick and a patch): written after the page
// has painted the interaction they measure, so it does not wait for them; the latest of a burst wins.
let pendingStats: Parameters<typeof recordStats> | undefined
function statsAfterPaint(...stats: Parameters<typeof recordStats>) {
  const scheduled = !!pendingStats
  pendingStats = stats
  if (scheduled) return
  const write = () => {
    if (!pendingStats) return
    const latest = pendingStats
    pendingStats = undefined
    recordStats(...latest)
    flush()
  }
  // After the next frame; a hidden page has no frames, so a timer stands in.
  requestAnimationFrame(() => setTimeout(write))
  setTimeout(write, 100)
}
// Things due later (beh:dueAt: the chat example's script) become beh:Due events, on the bus's
// clock; one that waits for a component to be shown waits while it is hidden.
const scheduler = new Scheduler(bus, {
  shown: (c) => screen.index.isShown(c, new Set([UI + 'shell'])),
  onHandled: () => {
    syncSettings()
    flush()
    scheduleWarmup()
  },
})
scheduler.attach()
// Copies (clip:Request) go to the page's clipboard; how it went comes back as an event (a toast).
new Clipboard(bus, {
  onHandled: () => {
    syncSettings()
    flush()
  },
}).attach()
// What is asserted full screen (fs:fullscreen) is shown so, or over the page where the browser
// will not; leaving it, by Esc or the browser's own control, comes back as an event.
new Fullscreen(bus, {
  element: (iri) => {
    const n = shell.nodeOf(iri)
    return n?.nodeType === 1 ? (n as Element) : undefined
  },
  onHandled: () => {
    syncSettings()
    flush()
  },
}).attach()
// Foreign components (ext:Island): Shoelace, Chart.js, Leaflet and flatpickr from a CDN, loaded when an island first shows,
// mounted in their slots after each patch; what they report comes back as events.
new Islands(bus, shell, {
  modules,
  widgets: { 'chart.js': chartJs, leaflet, flatpickr, tex },
  onHandled: () => {
    syncSettings()
    flush()
  },
}).attach()

// Files: the picker and drops (file:Pick, files dragged over the page) come in as events; uploads
// go to the site's stand-in server (the "demo" handler: a moment per file, and the first try of
// every third file fails, so progress, failure and retry can be seen).
let demoUploads = 0
const demoUpload: Uploader = (file, ctx) =>
  new Promise((resolve, reject) => {
    const fails = ++demoUploads % 3 === 0
    const total = Math.max(1, file.size)
    const steps = 12
    let step = 0
    const timer = setInterval(() => {
      step++
      ctx.onProgress(Math.round((total * step) / steps))
      if (fails && step === Math.round(steps / 2)) clearInterval(timer), reject(new Error('The connection to the server was lost.'))
      else if (step >= steps) clearInterval(timer), resolve({})
    }, 160)
    ctx.signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  })
// Files kept in the browser (file:keepIn: the file explorer) go to IndexedDB; their previews are
// made in a worker, so decoding a large photo never holds up the page. A kept file whose node the
// graphs loaded later bring is not freed first (the runtime's graphsLoaded, held above).
new Files(bus, {
  handlers: { demo: demoUpload },
  thumbnail: workerThumbnails(() => new Worker(scriptURL(thumbnailWorker), { type: 'module' })),
  onHandled: () => {
    syncSettings()
    flush()
  },
}).attach(shell)

// Changes of where we are go to the address; Back, Forward and typed or followed addresses
// come back as nav:Navigate events, and a followed link's target is brought into view. A step to
// another place starts at its top; Back and Forward return to where the page was.
navigation.attach(runtime, {
  bus,
  reveal: rendererReveal(shell),
  scroll: windowScroll(window),
  onNavigate: () => {
    syncSettings()
    flush()
  },
})

const checkPerf = perfRunner(runtime, flush)
syncSettings()
flush()

// Hidden views are evaluated in idle time, a slice at a time, so navigation finds
// them ready and interactions never pay for them.
const idle = whenIdle
let warming = false
function warmup(deadline: IdleDeadline) {
  const more = runtime.warm(Math.max(2, deadline.timeRemaining() - 2))
  flush()
  warming = more
  if (more) idle(warmup)
}
const scheduleWarmup = () => {
  if (!warming) (warming = true), idle(warmup)
}
// What the visitor did before the client was ready happens now (the page was taken over), once
// what handling it calls is defined (a replayed click schedules warming up).
if (takeover) takeover.replay()
performance.mark('sem:ready')
// From now on what declares sem:afterPaint, when a change shows it, comes after the page has painted
// (the first page had it with the rest).
runtime.paintFirst = true
runtime.painted()
scheduleWarmup()
// What the sections near the one shown would show is prepared, in idle time (sem:anticipates). A
// page rendered beforehand fetches the build's index and the texts of the other graphs, then takes in
// those that declare what the app stores (loadDeclaring), then the graphs ahead of need the app's
// memory budget asks for (ret:loadAhead: every graph on this site, so a first click takes none in).
if (firstGraphs)
  idle(() =>
    void loadDeclaring().then(async () => {
      const mode = loadAhead(runtime)
      anticipate(runtime, { flush, bring: mode === 'when-needed' ? undefined : bringAhead })
      // ret:Eager: as Near, and every other graph besides, a batch at a time, the likeliest first; above
      // Normal pressure the next batch waits (PageGraphs.takeEvery, #713). Marked once every graph is in.
      if (mode === 'eager') void pageGraphs_!.takeEvery(aheadPacing, { held: () => runtime.pressure !== 'normal' }).then(() => performance.mark('sem:ahead'))
    }),
  )
else anticipate(runtime, { flush })

/** Idle time to take graphs in, and a task after the browser's turn (with 40 ms to spend) for what a page shown needs now. */
const aheadPacing = {
  period: () => new Promise<IdleDeadline>((resolve) => idle(resolve)),
  task: () =>
    new Promise<IdleDeadline>((resolve) =>
      setTimeout(() => {
        const end = performance.now() + 40
        resolve({ timeRemaining: () => end - performance.now() })
      }),
    ),
  flush,
}

/** Before anticipation prepares an option: the graphs it would need, by what it would show and the address it would have (ret:Near). */
function bringAhead(contents: ReadonlySet<string>, control: string, option: string | undefined): Promise<unknown> | undefined {
  const graphs = pageGraphs_!
  const one = (s: string, p: string) => store.match(nn(s), nn(p), null)[0]?.object.value
  const target = one(control, NS.c + 'controls')
  const property = one(control, NS.c + 'property')
  const path = option && target && property ? navigation.pathWith(target, property, nn(option)) : undefined
  const which = () => graphs.ahead(contents, path)
  return which().length ? graphs.takeAhead(which, aheadPacing) : undefined
}

/**
 * After the first page, in idle time: the build's index of what each page needs (src/web/page-graphs.ts
 * uses it from then on) and the texts of every graph (a graph taken in later costs a parse, not a
 * fetch). Then the graphs that declare what the app stores (remembered state, kept files), taken in
 * ahead of need as several changes, so what they declare is restored and nothing is swept that one of
 * them declares (docs/RETENTION.md §8.11). What the page shown needs of them meanwhile (a move to
 * another page) is taken in at once (src/slices.ts arrive).
 */
async function loadDeclaring() {
  performance.mark('sem:graphs-fetch')
  const graphs = pageGraphs_!
  const stylesheet = document.querySelector<HTMLLinkElement>('link[rel=stylesheet][href$="semblance.css"]')?.href
  const [index] = await Promise.all([
    fetch(import.meta.env.BASE_URL + PAGE_GRAPHS_INDEX)
      .then((r) => (r.ok ? (r.json() as Promise<PageGraphsIndex>) : null))
      .catch(() => null),
    fetchGraphs(graphNames.filter((n) => !graphs.graphs.has(n))),
    stylesheet
      ? fetch(stylesheet)
          .then((r) => (r.ok ? r.text() : undefined))
          .then((t) => void (serverCss = t))
          .catch(() => {})
      : undefined,
  ])
  ontologyFetched()
  graphs.useIndex(index)
  // Without an index, every graph declares (a page may need any of them).
  const declaring = (index ? indexedDeclaringGraphs(index) : graphNames).filter((n) => !graphs.graphs.has(n))
  await graphs.takeAhead(() => declaring.filter((n) => !graphs.graphs.has(n)), aheadPacing)
  // (Their remembered state is back before storage may be swept of what no graph declares.)
  await persistence.restoreAdded().catch((e) => console.warn('[semblance] could not restore remembered state', e))
  graphsIn?.()
  flush()
  performance.mark('sem:graphs')
}
void recordMemory()
setInterval(() => void recordMemory(), 3000)

// A handle for poking at the graph from the console (dev builds only, and a production build made
// with VITE_SEMBLANCE_HANDLE=1 for measuring it: scripts/memory-walk.ts).
/** What on the page Semblance did not make, as the guard reads it (scripts/unmanaged-check.ts): each finding, and what allows it. */
function unmanaged() {
  const survey = surveyUnmanaged(document)
  const allowed = readAllowed(store)
  return {
    visible: survey.visible,
    managed: survey.managed,
    exceptions: allowed.exceptions.map((x) => x.iri),
    findings: survey.findings.map((f) => ({
      category: f.category,
      reason: f.reason,
      path: f.path,
      elements: f.elements,
      near: f.near && (f.near.renderer.index.focusOf(f.near.key) ?? f.near.key),
      exception: exceptionFor(f, allowed.exceptions)?.iri,
      allowed: allowed.categories.has(f.category),
    })),
  }
}
if (import.meta.env.DEV || import.meta.env.VITE_SEMBLANCE_HANDLE) Object.assign(window, { semblance: { runtime, store, screen, text, bus, shell, textDom, navigation, sandboxes, connectors, stalls, rendered, unmanaged } })
