import { EventBus, type Handled, type ReactionFn } from '../behaviour/events.ts'
import { migrateAuthored, readRetired } from '../retired.ts'
import type { FnRule } from '../engine/context.ts'
import { developmentBuild, exposeToDevtools } from '../devtools.ts'
import { DEFAULT_LAYERS, MOD, NS } from '../ns.ts'
import { Islands, type IslandAdapter, type WidgetLike } from '../foreign.ts'
import { DomRenderer } from '../render/dom.ts'
import type { HostContext, HostRenderer } from '../render/hosts.ts'
import { RenderedState } from '../rendered.ts'
import { indexedDbBackend } from '../persistence.ts'
import { browserFragments } from './fragments.ts'
import type { OffloadBackend } from '../retention/offload.ts'
import { MemoryPressure, type OnRetention } from '../retention/pressure.ts'
import { type Projection, Runtime } from '../runtime.ts'
import { configureFetching, doesNotFetch, type FetchPolicy, type GraphStore } from '../store/types.ts'
import { compileStyles } from '../style/compile.ts'
import { BOX_ATTRIBUTE, boxSelector, scopedCss } from '../style/scope.ts'
import { readPolicy, Refused, type SafetyPolicy } from '../safety.ts'
import { stopOverBudget } from '../budget.ts'
import { Files, type FilesOptions } from '../files.ts'
import { Fullscreen, type FullscreenOptions } from '../fullscreen.ts'
import { type IdleDeadline, whenIdle } from '../idle.ts'
import { attachConnectors } from './connectors.ts'
import { attachSnaps } from './snap.ts'
import { attachLightboxes } from './lightbox.ts'
import { attachAnchoredPopups } from './anchored-popups.ts'
import { attachSizeHandles } from './size-handles.ts'
import { attachStickyTop } from './sticky-top.ts'
import { copyStore, hasStore, initWeb, loadStoreInSlices, type PageOntology, slices, type StoreKind } from './load.ts'
import { replayKept, serverRendered, SSR_ATTRIBUTE, serverStyled, takeOver } from './takeover.ts'
import { markPlatform } from './platform.ts'
import { graphLanguages } from '../server/render.ts'
import { Navigation, type NavigationOptions, rendererReveal, windowScroll } from '../navigation.ts'
import { RemoteSources, type RemoteSourcesOptions } from '../remote.ts'
import { adoptSheet, dropSheet } from './builtins.ts'

export { DEFAULT_LAYERS }

export interface MountOptions {
  /** The IRI of the component to show: the root of the projection. */
  root: string
  /** Turtle to load besides Semblance's own ontology: your app's components, your component classes and their rules. */
  graphs?: string[]
  /**
   * Graphs the app loads after mount (`runtime.load`, a page's own graph when it is visited):
   * resolves once they are all in and their remembered state is restored (`persistence.restoreAdded()`).
   * Until then nothing sweeps storage of what no graph declares (kept files, offloaded history,
   * remembered state: `runtime.graphsLoaded`, docs/RETENTION.md §8.11); a promise that rejects never
   * lets them. Without it, every graph is there at mount.
   */
  graphsLoaded?: Promise<unknown>
  /**
   * Turtle from an untrusted author (a person, a page, a model), loaded after `graphs`: the root is
   * then rendered as authored content (src/safety.ts, docs/SAFETY.md). What the policy refuses
   * (script, event handler attributes, javascript: URLs, CSS that loads a resource, …) is left out and
   * reported through `onRefused`, as is a turn over the policy's work budgets (time, rule
   * evaluations, output), which is stopped. The policy, and the host effects' configuration (sources, locations,
   * uploads, modules), are read from the ontology and `graphs` alone (`trusted`).
   */
  authored?: string[]
  /**
   * Render into a shadow root of `element`, in a box of its own: ids, form association, popover and
   * command targets, named elements and style rules then stop at its boundary, which the browser
   * enforces, and the whole stylesheet is the shadow root's, scoped to the box. HTML a server
   * rendered into `element` is not taken over: it is rendered anew. For authored content
   * (docs/SAFETY.md), or any graph that should not share the page's document.
   */
  isolate?: 'shadow'
  /** The policy of authored content, instead of the framework's safe:Authored (read from a trusted store). */
  policy?: SafetyPolicy
  /** Hear about what the policy refused (by default console.warn). */
  onRefused?: (e: Error) => void
  /**
   * Semblance's ontology as the app ships it: the part its graphs use (docs/SUBSET.md), in place of
   * the whole ontology, which is then not fetched. The Vite plugin's `virtual:semblance/ontology`
   * gives it as Jelly (a file fetched as the module is imported, read frame by frame); Turtle works too.
   */
  ontology?: PageOntology
  /** The store; Semblance's own WASM engine when this build has it, else Hybrid. */
  store?: StoreKind
  /**
   * What `app.store.query` and `app.store.update` may fetch for SPARQL SERVICE and LOAD
   * (docs/FETCHING.md; default: nothing): the host's alone, as `sources` is. Rules, views and
   * reactions never fetch, and no graph, authored or not, can add to it. Needs one of Semblance's
   * engines ('wat' or 'rust'); `app.store.setFetchPolicy` replaces it.
   */
  fetchPolicy?: FetchPolicy
  /** Which implementation of a rendering to use when it has both: SPARQL (the default) or a function. */
  prefer?: 'sparql' | 'function'
  /** Function rules, by the name a sem:Rule's sem:function gives. */
  functions?: Record<string, FnRule>
  /** Reaction functions, by the name a beh:Reaction's sem:function gives (for stores without SPARQL). */
  reactions?: Record<string, ReactionFn>
  /** Layer IRIs to enable (DEFAULT_LAYERS otherwise). */
  layers?: Iterable<string>
  /** The viewer's languages, most preferred first (navigator.languages otherwise). */
  languages?: string[]
  /** Called after each event is handled and the DOM patched. */
  onHandled?: (h: Handled) => void
  /** The files effect (c:FileDrop: the picker, drops, uploads and their handlers); false leaves it off. */
  files?: Omit<FilesOptions, 'onHandled' | 'trusted'> | false
  /** The fullscreen effect (fs:fullscreen, fs:fullViewport): its host, or how long it may take; false leaves it off. */
  fullscreen?: Omit<FullscreenOptions, 'element' | 'onHandled'> | false
  /** Foreign components (ext:Island, docs/FOREIGN.md): widgets by their ext:widget name. */
  widgets?: Record<string, WidgetLike>
  /** Loaders by the name ext:module gives (a dynamic import: a custom element's definition, a library). */
  modules?: Record<string, () => Promise<unknown>>
  /** Adapters for kinds of foreign component beyond the built-in ones, by their ext:Adapter IRI. */
  adapters?: Record<string, IslandAdapter>
  /**
   * A component library that draws hosted components (ext:Hosted, docs/HOSTED.md): `reactHosts(…)`
   * from @semblance-dev/semblance-react, or an adapter of your own.
   */
  hosts?: HostRenderer
  /**
   * The navigation effect (nav:Location in the graph): the address is read before the first
   * projection, written back after changes, and links to the location's paths are followed in
   * place. On by default when the graph declares a location for `root`; false leaves it off.
   */
  navigation?: Omit<NavigationOptions, 'root'> | false
  /** Changes to make before the first projection (after the address is read): the same a server makes (renderToString's prepare). */
  prepare?: (store: GraphStore) => void
  /** Record provenance (ontology/layers/provenance.ttl). */
  provenance?: boolean
  /**
   * Retention (docs/RETENTION.md): where history the graph's policies offload goes (ret:Offload; by
   * default this browser's IndexedDB, database "semblance-offload"); false keeps nothing beyond what
   * the policies hold in memory, and says so on each stream's horizon.
   */
  retention?: { storage?: OffloadBackend | false }
  /**
   * The most memory the page should use, in bytes (docs/RETENTION.md): a ret:MemoryBudget for a graph
   * that declares none. Above it, what is hidden is evicted, the engines compacted and history
   * offloaded; what that does not relieve raises ret:Pressure, and last asks `onRetention`.
   */
  maxMemory?: number
  /**
   * Asked last, when the budget stays exceeded after every step of the pressure effect, or when the
   * browser refuses to store offloaded history and it waits in memory past its bound. Answer with a
   * new budget (`maxBytes`), or whether that history may be dropped (`drop`). Owned data is never dropped.
   */
  onRetention?: OnRetention
  /**
   * Remote sources (src:Source, docs/REMOTE.md): each source's store, by the source's IRI. The graph
   * says what a page binds to; the host, here, says where it is and with what credentials. Writes
   * a store has not answered are kept in `retention.storage` (by default) for the next page.
   */
  sources?: Omit<RemoteSourcesOptions, 'bus' | 'onChange' | 'trusted'>
  /**
   * Let Semblance DevTools find this app (src/devtools.ts): it is in the page's registry until it is
   * unmounted. By default in every build but a production one (process.env.NODE_ENV): any script on
   * the page can read the registry, and through it the whole graph, what is not shown included. True
   * exposes a production app too; false exposes none.
   */
  devtools?: boolean
  /**
   * Look at the page for HTML of the app's own, outside an island (src/web/page-check.ts), and say so in
   * a banner on it. By default in every build but a production one. False leaves it off, for a page whose
   * HTML around Semblance's is meant; the build's check is not changed by it.
   */
  check?: boolean
}

export interface MountedApp {
  store: GraphStore
  runtime: Runtime
  projection: Projection
  renderer: DomRenderer
  bus: EventBus
  /** The files effect, unless it was left off: the contents of picked and dropped files (fileOf). */
  files?: Files
  /** The navigation effect, when the graph declares a location for the root. */
  navigation?: Navigation
  /** What taking over server-rendered HTML did (when the element held some): nodes adopted, mismatches patched, events replayed. */
  takeover?: { nodes: number; mismatches: number; replayed: number }
  /** The islands effect: foreign components mounted in the slots islands render. */
  islands: Islands
  /** The rendered state of the components that ask for it (rnd:observes; ontology/layers/rendered.ttl). */
  rendered: RenderedState
  /** The remote-sources effect, when `sources` was given. */
  sources?: RemoteSources
  /** The memory budget's effect (docs/RETENTION.md): `step()` measures and acts now. */
  pressure: MemoryPressure
  /**
   * When content is authored: a store of the ontology and `graphs` alone, where the effects read
   * their configuration (sources, locations, uploads, modules), so the author cannot reconfigure
   * them. Give it to an effect you attach yourself (`new Persistence(app.store, backends, { trusted: app.trusted })`).
   * Released on unmount.
   */
  trusted?: GraphStore
  /** Patch the DOM with whatever changed since (after changing the store through runtime.apply). */
  flush(): void
  /** Detach effects, release the owned runtime and store, and remove injected styles. The DOM is left as it is. Safe to call again; the runtime and store must not be used afterwards. */
  unmount(): void
}

/**
 * Where a mount's startup is (performance marks `sem:mount:<step>`, for the startup numbers in
 * docs/SUBSET.md): start, fetched (the store's WebAssembly, and the whole ontology when it is
 * shipped whole), parsed (the store loaded: the app's ontology fetched and read, the graphs parsed), projected (the first projection), styles (compiled, or the server's taken), patched (the DOM
 * patched, or the server's taken over), interactive (every effect attached).
 */
const mark = (step: string) => globalThis.performance?.mark?.('sem:mount:' + step)

/** Authored mounts so far: each is a box of its own (src/style/scope.ts). */
let authoredBoxes = 0

/**
 * Mount a component graph into an element. (What to put in the graph - every component by what it is
 * for, with examples - is in the package's guide/README.md.) Load the store, compile the theme, project the
 * root on screen, patch it into `element` and route the element's events to reactions.
 * Hidden parts are evaluated in idle time; connectors (c:Connector) are drawn where their ends
 * are; picked, dropped and uploaded files go through the files effect (opts.files), and what is
 * asserted full screen or filling the window through the fullscreen effect (opts.fullscreen); foreign components (ext:Island) are mounted in their slots; the components that ask (rnd:observes) have their rendered state measured into the graph. Persistence, navigation and the other host effects are opt-in: attach them to `runtime` (see docs/GETTING-STARTED.md).
 */
export async function mount(element: HTMLElement, opts: MountOptions): Promise<MountedApp> {
  mark('start')
  const kind = opts.store ?? (hasStore('wat') ? 'wat' : 'hybrid')
  if (opts.fetchPolicy && kind !== 'wat' && kind !== 'rust') throw doesNotFetch(kind)
  // A store without SPARQL (N3) can only run function rules.
  const prefer = kind === 'n3' ? 'function' : (opts.prefer ?? 'sparql')
  await initWeb(kind, { ontology: opts.ontology === undefined })
  mark('fetched')
  // Over the whole ontology, or the part the app ships (opts.ontology: Turtle, or Jelly read as it
  // arrives), in slices: the page stays responsive meanwhile (server-rendered HTML scrolls, and
  // what is clicked is replayed at takeover).
  const pause = slices()
  const loaded = await loadStoreInSlices(kind, opts.ontology, opts.graphs ?? [], {}, pause)
  // Authored content: the policy, and the effects' configuration, are read from the trusted graphs
  // alone, kept apart from the store the author's graphs go into (they could add to either). Their
  // stylesheet is the page's; what the author's graphs add is scoped to the element (src/style/scope.ts).
  // The ontology is parsed once: the author's store starts as a copy of the trusted one.
  const trusted = opts.authored ? loaded : undefined
  const policy = opts.policy ?? (trusted && readPolicy(trusted))
  const isolated = opts.isolate === 'shadow'
  const trustedCss = trusted && !isolated && !serverStyled(element.ownerDocument) ? compileStyles(trusted) : ''
  // The fetch policy is the host's, set on the store itself: no graph is read for it.
  const onRefused = opts.onRefused ?? ((e: Error) => console.warn('[semblance]', e.message))
  // An author's graph written against an older framework: what was renamed moves, what went is reported.
  const authoredNow = trusted && opts.authored?.map((text) => {
    const r = migrateAuthored(text, readRetired(trusted))
    for (const t of r.moved) onRefused(new Error(`Authored graph: ${t} has a new name; it was read under that name.`))
    for (const t of r.gone) onRefused(new Error(`Authored graph: ${t} no longer exists.`))
    return r.text
  })
  const store = configureFetching(trusted ? copyStore(trusted, kind) : loaded, opts.fetchPolicy)
  for (const text of authoredNow ?? []) {
    store.loadTurtle(text)
    await pause()
  }
  mark('parsed')
  const config = trusted ?? store
  // Where we are, before the first projection: the address (a server rendered the same one).
  const declared = config.match(null, config.factory.namedNode(NS.nav + 'root'), config.factory.namedNode(opts.root)).length > 0
  const located = !!(opts.navigation && opts.navigation.location) || 'location' in globalThis
  const navigation = opts.navigation === false || !declared || !located ? undefined : new Navigation(store, { ...opts.navigation, root: opts.root, trusted })
  await navigation?.restore()
  opts.prepare?.(store)
  const doc = element.ownerDocument
  // Isolated: what is rendered is a box in a shadow root of the element (the rest goes on as usual,
  // in the box; `host` is the element events, effects and the renderer work in).
  const shadow = isolated ? (element.shadowRoot ?? element.attachShadow({ mode: 'open' })) : undefined
  const host: HTMLElement = shadow ? doc.createElement('div') : element
  if (shadow) shadow.replaceChildren(host)
  const ssr = !shadow && serverRendered(element)
  // HTML a server rendered into an isolated element is not taken over: it is rendered anew in the
  // shadow root. The server's copy goes (its ids and names would stay in the page's document), and
  // the capture script stops keeping what is done there: an event in the shadow root reaches it
  // retargeted to `element`, which would be held back for a takeover that never comes (#601).
  if (shadow && serverRendered(element)) {
    element.removeAttribute(SSR_ATTRIBUTE)
    element.replaceChildren()
    replayKept(element, { discard: true })
  }
  const runtime = new Runtime(store)
  // Graphs that come later: what sweeps storage waits for them.
  if (opts.graphsLoaded) {
    const release = runtime.holdGraphs()
    opts.graphsLoaded.then(release, () => {})
  }
  // History its policies let go is offloaded to this browser's storage, from where it can come back.
  const offload = opts.retention?.storage === false ? undefined : (opts.retention?.storage ?? (typeof indexedDB === 'undefined' ? undefined : indexedDbBackend('semblance-offload')))
  if (offload) void runtime.retention.use(offload)
  const projection = runtime.project({
    modality: MOD.Screen,
    layers: opts.layers ?? DEFAULT_LAYERS,
    prefer,
    functions: opts.functions,
    // Server-rendered HTML was rendered in the graph's language: the client's first render must be the same.
    languages: opts.languages ?? (ssr ? graphLanguages(store, opts.root) : [...(globalThis.navigator?.languages ?? [])]),
    provenance: opts.provenance,
    name: 'screen',
    roots: [opts.root],
    policy,
  }, policy ? (e) => (e instanceof Refused ? onRefused(e) : console.error(e)) : undefined)
  mark('projected')
  // Over a work budget (authored content): the turn is stopped, and reported.
  const overBudget = () => {
    const refused = policy && stopOverBudget(runtime, opts.root)
    if (refused) onRefused(refused)
    return !!refused
  }
  overBudget()

  // The key hints' spelling (a server-rendered page's head has marked it already; a shadow root's box reads its own).
  markPlatform(doc)
  if (shadow) markPlatform(host)
  // A server-rendered page links the stylesheet the server compiled: the same, so it is not compiled again.
  const sheet = !shadow && serverStyled(doc) ? undefined : new (doc.defaultView ?? globalThis).CSSStyleSheet()
  // Authored content stays in its box: the element (as the server marked it, or a box of its own). In
  // a shadow root, everything is in its box.
  if ((policy || shadow) && !host.hasAttribute(BOX_ATTRIBUTE)) host.setAttribute(BOX_ATTRIBUTE, `${policy ? 'authored' : 'isolated'}-${++authoredBoxes}`)
  if (sheet) {
    const css = compileStyles(store, { policy, onRefused })
    const box = host.getAttribute(BOX_ATTRIBUTE)
    sheet.replaceSync(box ? [trustedCss, scopedCss(css, trustedCss, boxSelector(box))].filter(Boolean).join('\n\n') : css)
    adoptSheet(shadow ?? doc, sheet)
  }
  mark('styles')

  const hostContext: HostContext = { runtime, projection }
  const hosts = opts.hosts?.(projection.index, hostContext)
  const renderer = new DomRenderer(projection.index, host, opts.root, hosts)
  // The server's DOM is taken over as it is: no node is created for what it already shows.
  const adopted = ssr ? takeOver(renderer) : undefined
  const flush = () => renderer.flush()

  // Hidden parts (other tabs, closed panels) are evaluated a slice at a time when the page is idle.
  const idle = whenIdle
  let warming = false
  let stopped = false
  const warm = (deadline: IdleDeadline) => {
    if (stopped) return
    const more = runtime.warm(Math.max(2, deadline.timeRemaining() - 2))
    flush()
    warming = more
    if (more) idle(warm)
  }
  const scheduleWarmup = () => {
    if (!warming && !stopped) (warming = true), idle(warm)
  }

  const bus = new EventBus(runtime, projection, { functions: opts.reactions, prefer })
  if (opts.retention?.storage !== false) browserFragments(runtime, bus)
  hostContext.bus = bus
  hostContext.onHandled = (h) => {
    flush()
    scheduleWarmup()
    opts.onHandled?.(h)
  }
  const detach = bus.attach(renderer, (h) => {
    flush()
    scheduleWarmup()
    opts.onHandled?.(h)
  })
  flush()
  mark('patched')
  scheduleWarmup()
  // Connectors are drawn where their ends are (nothing to do while there is none).
  const connectors = attachConnectors(host)
  // Files: a file:Pick opens the system picker, files dropped on a file drop's zone arrive, and
  // accepted files are uploaded as their drop says; each reports back as events on the bus.
  const files =
    opts.files === false
      ? undefined
      : new Files(bus, {
          ...opts.files,
          trusted,
          onHandled: (h) => {
            flush()
            scheduleWarmup()
            opts.onHandled?.(h)
          },
        })
  const detachFiles = files?.attach(renderer)
  // Full screen and filling the window: fs:fullscreen and fs:fullViewport on a component are shown
  // so; the browser leaving on its own, or Esc, comes back as an event.
  const detachFullscreen =
    opts.fullscreen === false
      ? undefined
      : new Fullscreen(bus, {
          ...opts.fullscreen,
          element: (iri) => {
            const n = renderer.nodeOf(iri)
            return n?.nodeType === 1 ? (n as Element) : undefined
          },
          document: opts.fullscreen?.document ?? doc,
          onHandled: (h) => {
            flush()
            scheduleWarmup()
            opts.onHandled?.(h)
          },
        }).attach()
  // Swiped tracks (a carousel, a lightbox) report where they came to rest and follow the graph.
  const snaps = attachSnaps(host)
  // Lightboxes grow from their image and give it back, slide between images, zoom and pan.
  const lightboxes = attachLightboxes(host)
  const popups = attachAnchoredPopups(host, node => !renderer.inSlot(node))
  // Size handles say what their boxes come to, which only the page knows.
  const sizeHandles = attachSizeHandles(renderer)
  // What sticks to the top sticks below the app bar, as tall as the page lays it out (--sem-sticky-top).
  const stickyTop = attachStickyTop(element)
  // Foreign components are mounted in their islands' slots after each patch (nothing to do while there is none).
  const islands = new Islands(bus, renderer, {
    // Authored content mounts only the islands the policy allows (src/safety.ts).
    policy,
    widgets: opts.widgets,
    modules: opts.modules,
    adapters: opts.adapters,
    trusted,
    onHandled: (h) => {
      flush()
      scheduleWarmup()
      opts.onHandled?.(h)
    },
  })
  const detachIslands = islands.attach()
  // A later turn over budget (an event's): stopped once the turn has ended, and the page patched.
  const detachStall = policy ? runtime.watchdog.onStall(() => queueMicrotask(() => !stopped && overBudget() && flush())) : undefined
  // Where the components that ask for it are, and in what state (nothing is measured while none asks).
  // The page is patched only when a rule that reads the state derived something from it.
  const derived = () => projection.engine.stats.derivedAdded + projection.engine.stats.derivedRemoved
  let derivedBefore = derived()
  const rendered = new RenderedState(runtime, renderer, {
    onWrite: () => {
      if (derived() !== derivedBefore) flush()
      derivedBefore = derived()
    },
  })
  const detachRendered = rendered.attach()
  // The window's scroll follows the location only where the location is the window's own address.
  const win = doc.defaultView
  const scroll = win && !(opts.navigation && opts.navigation.location) ? windowScroll(win) : undefined
  const detachNavigation = navigation?.attach(runtime, { bus, links: host, onNavigate: flush, reveal: rendererReveal(renderer), scroll })
  // Remote sources: their part of the graph is loaded, follows the stores, and is written back.
  // Writes the stores have not answered wait in the same storage as offloaded history, for the next page.
  const sources = opts.sources && new RemoteSources(runtime, { storage: offload ?? false, ...opts.sources, trusted, bus, onChange: () => (flush(), scheduleWarmup()) })
  const detachSources = sources?.attach()
  // The memory budget: measured in idle time, answered by eviction, compaction, offloading, the app's
  // reactions and last the host (docs/RETENTION.md).
  const pressure = new MemoryPressure(runtime, { bus, maxBytes: opts.maxMemory, onRetention: opts.onRetention, onChange: flush })
  const detachPressure = pressure.attach()
  // What the visitor did before now (a click, typing) happens now, on the adopted nodes.
  const takeover = adopted && { nodes: adopted.nodes, mismatches: adopted.mismatches, replayed: adopted.replay() }
  const conceal = (opts.devtools ?? developmentBuild()) ? exposeToDevtools({ root: opts.root, runtime, projection, renderer, bus, flush }) : undefined
  // HTML of the app's own is said on the page itself, while it is being built; never loaded otherwise.
  let pageCheck: { stop(): void } | undefined
  if ((opts.check ?? developmentBuild()) && !policy && !shadow)
    void import('./page-check.ts').then(({ checkPage }) => {
      if (!stopped) pageCheck = checkPage({ renderer, store, root: opts.root, graphs: opts.graphs ?? [] })
    })
  mark('interactive')

  return {
    store,
    runtime,
    projection,
    renderer,
    bus,
    files,
    navigation,
    takeover,
    pressure,
    islands,
    rendered,
    sources,
    trusted,
    flush,
    unmount() {
      if (stopped) return
      stopped = true
      conceal?.()
      pageCheck?.stop()
      detach()
      detachFiles?.()
      detachFullscreen?.()
      detachIslands()
      detachStall?.()
      hosts?.dispose()
      connectors.dispose()
      snaps.dispose()
      lightboxes.dispose()
      popups()
      sizeHandles()
      stickyTop.dispose()
      detachRendered()
      detachNavigation?.()
      detachSources?.()
      detachPressure()
      if (sheet) dropSheet(shadow ?? doc, sheet)
      renderer.dispose()
      runtime.dispose()
      trusted?.dispose?.()
    },
  }
}
