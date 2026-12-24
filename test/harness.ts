import { readdirSync, readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { vi } from 'vitest'
import { EventBus, type ReactionFn } from '../src/behaviour/events.ts'
import type { Clock } from '../src/behaviour/clock.ts'
import { Scheduler } from '../src/behaviour/schedule.ts'
import { Clipboard, type ClipboardLike } from '../src/clipboard.ts'
import { type FileLike, Files, type PickOptions, type UploadContext } from '../src/files.ts'
import { Fullscreen, type FullscreenHost } from '../src/fullscreen.ts'
import { type FileStoreBackend, memoryFileStore } from '../src/file-store.ts'
import { todoApp, todoReactions } from '../src/examples/todo.ts'
import { Navigation, type NavigationOptions } from '../src/navigation.ts'
import type { OpenPages } from '../src/pages.ts'
import { type Backend, Persistence } from '../src/persistence.ts'
import { isExampleSource, recordSources } from '../src/sources.ts'
import type { GraphStore } from '../src/store/types.ts'
import { loadStore, type StoreKind } from '../src/node/load.ts'
import { A11Y, ANN, FS, KEY, MOD, NS, SEM, ST, STY, VAL } from '../src/ns.ts'
import { DomRenderer } from '../src/render/dom.ts'
import { RenderedState } from '../src/rendered.ts'
import { Runtime } from '../src/runtime.ts'
import { FakeLayout } from './rendered-layout.ts'
import { surveyUnmanaged, type UnmanagedOptions } from '../src/web/unmanaged.ts'

const UI = 'https://semblance.dev/demo#'

/**
 * What in `root` is visible and not made by Semblance (src/web/unmanaged.ts), each as
 * "category reason: path", so a test can assert a page or a component has none:
 * `expect(notMadeBySemblance(shell.document)).toEqual([])`. Without layout (linkedom), what is not
 * hidden counts as visible.
 */
export function notMadeBySemblance(root: ParentNode, opts?: UnmanagedOptions): string[] {
  return surveyUnmanaged(root, opts).findings.map((f) => `${f.category} ${f.reason}: ${f.path}`)
}
export const appGraph = readFileSync(new URL('../demo/app.ttl', import.meta.url), 'utf8')
const galleryDir = new URL('../demo/gallery/', import.meta.url)
export const galleryFiles = Object.fromEntries(readdirSync(galleryDir).filter((f) => f.endsWith('.ttl')).sort().map((f) => ['demo/gallery/' + f, readFileSync(new URL(f, galleryDir), 'utf8')]))
const gallery = Object.values(galleryFiles)
/** As the host does: the examples' own files (and the todo app's graph) as c:SourceText. */
const sources = (store: GraphStore) => {
  recordSources(store, { 'src/examples/todo.ts': todoApp(5), ...Object.fromEntries(Object.entries(galleryFiles).filter(([p]) => isExampleSource(p))) })
  return store
}

/**
 * A turn of the event loop, so that what a test has let go (a disposed runtime and its store) can be
 * collected: test/setup.ts holds each store weakly, and V8 keeps what a WeakRef was made for alive
 * until the microtask queue drains, which awaiting promises alone never lets it do. A test that mounts
 * many sites one after another awaits this after each dispose; without it, every site it mounted stays
 * in the heap until the test ends (#548: deferred-graphs ran out of a 4 GB heap).
 */
export const released = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/**
 * A page for `mount()` (src/web/mount.ts) in linkedom, as a browser gives it: constructable
 * stylesheets, frames that never come, and the wat engine's build fetched from rdf-engine/build/.
 * `html` is the document, a server-rendered one included; the mount element is `#app`. The globals it
 * stubs are the test's to restore (`vi.unstubAllGlobals()`).
 */
export function pageHost(html = '<!doctype html><html><body><main id="app"></main></body></html>') {
  const { document, window } = parseHTML(html)
  document.adoptedStyleSheets = []
  class Sheet {
    text = ''
    replaceSync(text: string) {
      this.text = text
    }
  }
  Object.defineProperty(window, 'CSSStyleSheet', { value: Sheet, configurable: true })
  Object.defineProperty(window, 'requestAnimationFrame', { value: () => 1, configurable: true })
  Object.defineProperty(window, 'cancelAnimationFrame', { value: () => {}, configurable: true })
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal('fetch', async () => new Response(readFileSync(new URL('../rdf-engine/build/wat.wasm', import.meta.url)), { headers: { 'Content-Type': 'application/wasm' } }))
  return { document, window, element: document.getElementById('app')! }
}

/** The demo's whole interface (demo/app.ttl), projected into a DOM and driven only through events. */
export function mountShell(todos = 5, kind: StoreKind = 'oxigraph', prefer: 'sparql' | 'function' = 'sparql', clock?: Clock) {
  return mount(workbench(sources(loadStore(kind, todoApp(todos), appGraph, ...gallery))), prefer, clock)
}

/** As mountShell, with the loaded graph changed by `prepare` before anything is projected. */
export function mountShellPrepared(prepare: (store: GraphStore) => void, prefer: 'sparql' | 'function' = 'sparql', kind: StoreKind = 'oxigraph') {
  const store = workbench(sources(loadStore(kind, todoApp(5), appGraph, ...gallery)))
  prepare(store)
  return mount(store, prefer)
}

/** The site as a visitor first sees it: the landing page, tools closed (with `extra` Turtle loaded too). */
export function mountSite(kind: StoreKind = 'oxigraph', prefer: 'sparql' | 'function' = 'sparql', clock?: Clock, extra: string[] = []) {
  return mount(sources(loadStore(kind, todoApp(5), appGraph, ...gallery, ...extra)), prefer, clock)
}

/**
 * The site without some of its gallery files (by name, `_ex-settings.ttl`): their texts, to load
 * into the running site later (Runtime.load), as a page that loads its graphs as it needs them does.
 */
export function mountSiteWithout(held: string[], kind: StoreKind = 'oxigraph', prefer: 'sparql' | 'function' = 'sparql') {
  const keep = Object.entries(galleryFiles).filter(([p]) => !held.some((h) => p.endsWith('/' + h)))
  const later = held.map((h) => galleryFiles['demo/gallery/' + h]!)
  return { ...mount(sources(loadStore(kind, todoApp(5), appGraph, ...keep.map(([, t]) => t))), prefer), later }
}

/**
 * Most tests start where the demo's Playground page was: the todo example shown, with the
 * tools open (written before the first projection, as a restored session would be).
 */
function workbench(store: GraphStore): GraphStore {
  const f = store.factory
  const set = (s: string, p: string, o: Parameters<typeof f.quad>[2]) => {
    for (const q of store.match(f.namedNode(s), f.namedNode(p), null)) store.delete(q)
    store.add(f.quad(f.namedNode(s), f.namedNode(p), o))
  }
  set(UI + 'app', UI + 'page', f.namedNode(UI + 'Examples'))
  set(UI + 'app', UI + 'example', f.namedNode(UI + 'ExTodo'))
  set(UI + 'tools', NS.c + 'open', f.literal('true', f.namedNode(NS.xsd + 'boolean')))
  return store
}

/**
 * The shell with persistence over the given backends, as the host runs it: remembered
 * state is restored before the first projection; `persistence.flush()` writes now.
 */
export async function mountRemembering(backends: Record<string, Backend>, clock?: Clock, held: string[] = [], kind: StoreKind = 'oxigraph', prefer: 'sparql' | 'function' = 'sparql') {
  const keep = Object.entries(galleryFiles).filter(([p]) => !held.some((h) => p.endsWith('/' + h)))
  const store = workbench(sources(loadStore(kind, todoApp(5), appGraph, ...keep.map(([, t]) => t))))
  const persistence = new Persistence(store, backends, { delayMs: 60_000 })
  await persistence.restore()
  const shell = mount(store, prefer, clock)
  persistence.attach(shell.runtime, { bus: shell.bus })
  return { ...shell, persistence, later: held.map((h) => galleryFiles['demo/gallery/' + h]!) }
}

/**
 * The site with the navigation effect over an injected location and history (and, given
 * backends, persistence), as the host runs it: storage, then the URL, before the first projection.
 */
export async function mountNavigating(opts: NavigationOptions, backends?: Record<string, Backend>, prefer: 'sparql' | 'function' = 'sparql', kind: StoreKind = 'oxigraph', clock?: Clock) {
  const store = sources(loadStore(kind, todoApp(5), appGraph, ...gallery))
  const persistence = backends && new Persistence(store, backends, { delayMs: 60_000 })
  await persistence?.restore()
  const navigation = new Navigation(store, { root: UI + 'shell', ...opts, persistence })
  await navigation.restore()
  const shell = mount(store, prefer, clock)
  persistence?.attach(shell.runtime, { bus: shell.bus })
  // Clicks on links are taken over where the host takes them over: the document.
  navigation.attach(shell.runtime, { bus: shell.bus, onNavigate: () => shell.shell.flush(), links: opts.links ?? shell.document })
  return { ...shell, persistence, navigation }
}

/**
 * The site with persistence over the given backends and files kept in `kept` (a memory stand-in
 * for the browser's file store), as the host runs it: remembered state is restored before the first
 * projection. Mount it again with the same backends and store to see what survives a reload.
 */
export async function mountSiteKeeping(backends: Record<string, Backend>, kept: FileStoreBackend, prefer: 'sparql' | 'function' = 'sparql', held: string[] = [], pages?: OpenPages) {
  const keep = Object.entries(galleryFiles).filter(([p]) => !held.some((h) => p.endsWith('/' + h)))
  const store = sources(loadStore('oxigraph', todoApp(5), appGraph, ...keep.map(([, t]) => t)))
  const persistence = new Persistence(store, backends, { delayMs: 60_000 })
  await persistence.restore()
  const shell = mount(store, prefer, undefined, kept, pages)
  // With graphs held back, the host holds "every graph has loaded" until they have come (loadLater), as demo/main.ts does until loadRest ends.
  const graphsLoaded = held.length ? shell.runtime.holdGraphs() : undefined
  persistence.attach(shell.runtime, { bus: shell.bus })
  if (!held.length) await shell.files.ready
  shell.shell.flush()
  /** The held graphs arrive, their remembered state is put back, and the host says every graph is there. */
  const loadLater = async () => {
    for (const h of held) shell.runtime.load(galleryFiles['demo/gallery/' + h]!)
    await persistence.restoreAdded()
    graphsLoaded?.()
    await shell.files.ready
    shell.shell.flush()
  }
  return { ...shell, persistence, loadLater }
}

/**
 * `clock` is the host's time (beh:at, beh:dueAt): a ManualClock lets a test move it; by default nothing due fires.
 * `kept` is where files are kept (file:keepIn): a memory store (a fresh one by default).
 */
function mount(store: GraphStore, prefer: 'sparql' | 'function', clock?: Clock, kept: FileStoreBackend = memoryFileStore(), pages?: OpenPages) {
  const { document, window } = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>')
  const runtime = new Runtime(store)
  // The browser's open pages (src/pages.ts), when the test models several tabs.
  if (pages) runtime.pages = pages
  const layers = [A11Y.Layer, STY.Layer, SEM.SourceLayer, SEM.TooltipLayer, VAL.Layer, VAL.ShapesLayer, KEY.Layer, ST.Layer, ANN.Layer, SEM.DocsLayer, NS.prv + 'Layer', FS.Layer]
  const screen = runtime.project({ modality: MOD.Screen, layers, prefer, provenance: true, name: 'screen', roots: [UI + 'shell'] }, (e) => {
    throw e
  })
  const shell = new DomRenderer(screen.index, document.getElementById('app')!, UI + 'shell')
  shell.flush()
  // Views that follow their queries refresh at the next frame (a microtask here).
  runtime.onRefresh(() => shell.flush())
  const bus = new EventBus(runtime, screen, { functions: { ...todoReactions, ...FAULT_FUNCTIONS }, prefer, clock })
  bus.attach(shell, () => shell.flush())
  // Things due later (beh:dueAt) become beh:Due events; one waiting to be shown waits.
  const scheduler = new Scheduler(bus, { shown: (c) => screen.index.isShown(c, new Set([UI + 'shell'])), onHandled: () => shell.flush() })
  scheduler.attach()
  // Copies go to a clipboard the test can read (clipboard.text); none fails, as without a page.
  const clipboard = { text: undefined as string | undefined, available: true, writeText: async (t: string) => void (clipboard.text = t) }
  const copies = new Clipboard(bus, {
    clipboard: { writeText: (t) => (clipboard.available ? clipboard.writeText(t) : Promise.reject(new Error('No clipboard'))) } satisfies ClipboardLike,
    onHandled: () => shell.flush(),
  })
  copies.attach()
  // Files: the picker hands over what the test put in picker.next (none: it was closed), and the
  // "demo" upload handler waits for the test to say how each upload goes (uploads.get(file)).
  const picker = { next: null as FileLike[] | null, asked: [] as PickOptions[] }
  const urls = { made: 0, revoked: [] as string[] }
  type Upload = { file: FileLike; ctx: UploadContext; resolve(r?: { location?: string }): void; reject(e: Error): void }
  const uploads = new Map<string, Upload>()
  const files = new Files(bus, {
    picker: async (opts) => {
      picker.asked.push(opts)
      const chosen = picker.next
      picker.next = null
      return chosen
    },
    handlers: { demo: (file, ctx) => new Promise((resolve, reject) => void uploads.set(ctx.file, { file, ctx, resolve, reject })) },
    progressEvery: 0,
    // Kept files: the store the test gave; an image's preview is a stand-in made at once, and
    // addresses are numbered (urls.made, urls.revoked say which were given out and taken back).
    keep: kept,
    thumbnail: async (image) => new Blob([`preview of ${(image as FileLike).name}`], { type: 'image/webp' }),
    urls: { create: () => `blob:test/${++urls.made}`, revoke: (u) => void urls.revoked.push(u) },
    onHandled: () => shell.flush(),
  })
  files.attach(shell)
  // Full screen goes to a stand-in host the test can read (fullscreen.element) and drive: one
  // that refuses (allowed = false), and the person leaving on their own (leave(), as Esc does).
  const listeners = new Set<() => void>()
  const fullscreen: FullscreenHost & { allowed: boolean; element: Element | null; requests: Element[]; leave(): void } = {
    allowed: true,
    element: null as Element | null,
    requests: [] as Element[],
    enabled: () => true,
    request(el: Element) {
      fullscreen.requests.push(el)
      if (!fullscreen.allowed) return Promise.reject(new Error('Refused'))
      fullscreen.element = el
      for (const l of listeners) l()
      return Promise.resolve()
    },
    exit(_el?: Element) {
      fullscreen.element = null
      for (const l of listeners) l()
      return Promise.resolve()
    },
    current: () => fullscreen.element,
    watch(changed: () => void) {
      listeners.add(changed)
      return () => void listeners.delete(changed)
    },
    leave() {
      fullscreen.element = null
      for (const l of listeners) l()
    },
  }
  const screens = new Fullscreen(bus, {
    element: (iri) => {
      const n = shell.nodeOf(iri)
      return n?.nodeType === 1 ? (n as Element) : undefined
    },
    document: document as unknown as Document,
    host: fullscreen,
    onHandled: () => shell.flush(),
  })
  screens.attach()
  // The rendered state of what asks for it (rnd:observes), measured from a layout the test sets;
  // frames are the test's: rendered.flush() measures.
  const layout = new FakeLayout((el) => {
    const key = shell.keyOf(el)
    return key === undefined ? undefined : screen.index.focusOf(key)
  })
  const rendered = new RenderedState(runtime, shell, { layout, frame: () => {}, onWrite: () => shell.flush() })
  rendered.attach()
  const fire = (el: Element, type: string, init: object = {}) => el.dispatchEvent(new window.Event(type, { bubbles: true, ...init }))
  const app = () => store.factory.namedNode(UI + 'app')
  const value = (p: string) => store.match(app(), store.factory.namedNode(p), null)[0]?.object.value
  const set = (s: string, p: string, o: string) => {
    const f = store.factory
    runtime.apply({ remove: store.match(f.namedNode(s), f.namedNode(p), null), add: [f.quad(f.namedNode(s), f.namedNode(p), o.startsWith('"') ? f.literal(o.slice(1, -1), f.namedNode(NS.xsd + 'boolean')) : f.namedNode(o))] })
  }
  /**
   * A page of the site. 'Playground' is the todo example with the tools open (what the
   * Playground page was before the site had pages); 'Performance' is the docs' live section.
   */
  const showPage = (page: 'Home' | 'Docs' | 'Components' | 'Examples' | 'Playground' | 'Performance') => {
    if (page === 'Playground') {
      set(UI + 'app', UI + 'example', UI + 'ExTodo')
      set(UI + 'tools', NS.c + 'open', '"true"')
    }
    if (page === 'Performance') set(UI + 'app', UI + 'docSection', UI + 'DocPerformance')
    set(UI + 'app', UI + 'page', UI + (({ Playground: 'Examples', Performance: 'Docs' } as Record<string, string>)[page] ?? page))
    shell.flush()
  }
  return { document, window, store, runtime, screen, shell, bus, scheduler, clipboard, copies, files, picker, uploads, fullscreen, screens, kept, urls, layout, rendered, fire, value, showPage }
}


// --- Faults ----------------------------------------------------------------------------------------
// What a test injects to make one part fail on purpose (#624): a rule, a reaction, a due reaction.
// Each fails only where the graph flags it (`fault:faults` on the focus or the event's target), so a
// run with the flag and one without load the same graphs, and what the fault left behind shows as a
// difference between them (test/faults.test.ts).

export const FAULT = 'urn:fault:'

/** A reaction function that throws when its target is flagged `fault:faults`, and changes nothing otherwise. */
export const FAULT_FUNCTIONS: Record<string, ReactionFn> = {
  'fault:throw': (ctx) => {
    if (ctx.match(ctx.target, FAULT + 'faults', null).length) throw new Error(`injected fault at <${ctx.target.value}>`)
    return { remove: [], add: [] }
  },
}

/**
 * A rule over every button that notes its label under a node it mints, and mints a blank node
 * instead for a button flagged `fault:faults`: the engine refuses it and the rule throws on that
 * focus alone.
 */
export const FAULTY_RULE = `
  @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
  <${FAULT}Notes> a sem:Rule ; sem:targets c:Button ; sem:stratum 1 ;
    sem:construct """CONSTRUCT { $this <${FAULT}note> ?n . ?n <${FAULT}label> ?l }
      WHERE { $this a c:Button ; c:label ?l . OPTIONAL { $this <${FAULT}faults> ?b }
              BIND(IF(BOUND(?b), BNODE(), IRI(CONCAT(STR($this), "/~note"))) AS ?n) }""" .`

/** A reaction to `when` (a beh: event class) on `source` that throws when `source` is flagged. */
export const faultyReaction = (name: string, when: string, source: string) => `
  @prefix sem: <${NS.sem}> . @prefix beh: <${NS.beh}> .
  <${FAULT}${name}> a beh:Reaction ; beh:when <${when}> ; beh:source <${source}> ; sem:function "fault:throw" .`

/** A browser tab's address and history, as the navigation effect sees them; `url` is where it is. */
export function browserTab(start: string) {
  const entries = [new URL(start, 'https://semblance.test/')]
  let at = 0
  const location = {
    get pathname() {
      return entries[at]!.pathname
    },
    get search() {
      return entries[at]!.search
    },
    get hash() {
      return entries[at]!.hash
    },
  }
  const history = {
    state: null as unknown,
    pushState(d: unknown, _u: string, url: string) {
      entries.splice(at + 1, Infinity, new URL(url, entries[at]))
      at++
      history.state = d
    },
    replaceState(d: unknown, _u: string, url: string) {
      entries[at] = new URL(url, entries[at])
      history.state = d
    },
  }
  return {
    location,
    history,
    events: new EventTarget(),
    get url() {
      return location.pathname + location.search + location.hash
    },
  }
}
