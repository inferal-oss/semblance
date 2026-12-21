// Rendering a site (src/server/site.ts) in Node: one address at a time from a fresh store, a
// static build of every address with worker processes, and a request handler for a server
// (docs/SSR.md).
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { followDelta, inPlaceKey, readLocations, routesOf, setBase } from '../navigation.ts'
import { renderDocument, type DocumentOptions } from '../server/document.ts'
import { contentSecurityPolicy, inlineScriptHashes, inlineStyleHashes, withCsp } from '../server/csp.ts'
import { type Rendered, renderToString, serializeRoot } from '../server/render.ts'
import type { Site } from '../server/site.ts'
import { type WarmOptions, warmRenderer, type WarmRenderer } from '../server/warm.ts'
import { configureFetching, type GraphStore } from '../store/types.ts'
import { appOntology, loadStore, loadStoreOf, loadStoreWithOntology, ontologyFiles } from './load.ts'
import type { Subset } from '../subset.ts'
import { boundGraphs } from '../web/page-graphs.ts'
import { PAGE_GRAPHS_INDEX, type PageGraphsIndex } from '../web/takeover.ts'
import type { WideRead } from '../engine/context.ts'
import { type AuditedRead, encodePageGraphs, graphIndex, neededGraphs, pageGraphsMeta, placedGraphs, type GraphIndex } from '../server/page-graphs.ts'
import { auditReads } from '../engine/context.ts'
import { compileStyles } from '../style/compile.ts'

export interface RenderSiteOptions {
  /** One self-contained file (where we are goes in the fragment; Site.setup decides how). */
  single?: boolean
  /** Where the site is served from (nav:base): "/" by default. */
  base?: string
  /** Compile the stylesheet too (default true). */
  styles?: boolean
  /** A warm renderer's recycling (WarmOptions.recycle): when a runtime is loaded afresh. */
  recycle?: WarmOptions['recycle']
}

const graphsOf = new WeakMap<Site, Promise<Record<string, string>>>()

/** A site's graphs by name (a list's are numbered). */
export function namedGraphs(site: Site): Promise<Record<string, string>> {
  let graphs = graphsOf.get(site)
  if (!graphs) graphsOf.set(site, (graphs = Promise.resolve(site.graphs()).then((g) => (Array.isArray(g) ? Object.fromEntries(g.map((t, i) => [String(i), t])) : g))))
  return graphs
}

const subsetOf = new WeakMap<Site, Promise<Subset | undefined>>()

/** The part of the framework's ontology a site's graphs use, when it ships only that (Site.subset). */
export function siteOntology(site: Site): Promise<Subset | undefined> {
  let subset = subsetOf.get(site)
  if (!subset) subsetOf.set(site, (subset = site.subset ? namedGraphs(site).then((named) => appOntology(Object.values(named), site.subset === true ? {} : site.subset || {})) : Promise.resolve(undefined)))
  return subset
}

/**
 * A fresh store with the site's graphs, set up as its client sets it up: all of them, or only the
 * named ones (`ontology/<file>` and the site's own names), as a page's client loads them first;
 * over the part of the ontology the site uses when it ships only that (Site.subset).
 */
export async function siteStore(site: Site, opts: RenderSiteOptions & { graphs?: ReadonlySet<string> } = {}): Promise<GraphStore> {
  const named = await namedGraphs(site)
  const subset = await siteOntology(site)
  const only = opts.graphs
  const kind = site.store ?? 'wat'
  const data = Object.entries(named).filter(([n]) => !only || only.has(n)).map(([, t]) => t)
  const store = configureFetching(subset ? loadStoreWithOntology(kind, subset.turtle, ...data) : only ? loadStoreOf(kind, only, ...data) : loadStore(kind, ...data), site.fetchPolicy)
  site.setup?.(store, { single: !!opts.single, ...(only && { graphs: only }) })
  // Where its paths start, and where relative URLs in its data resolve, on every page (one file: as given).
  if (!opts.single) setBase(store, opts.base ?? '/')
  return store
}

/** How a site's live examples are rendered on the server: each sandbox in a store of the site's kind, as its client builds them. */
const sandboxesOf = (site: Site) => ({ load: (...turtle: string[]) => loadStore(site.store ?? 'wat', ...turtle) })

/** Render one address of a site, as its client's first render of it. */
export async function renderSite(site: Site, url: string, opts: RenderSiteOptions & { graphs?: ReadonlySet<string>; prefer?: 'sparql' | 'function'; siteCss?: () => string } = {}): Promise<Rendered & { attributes: Record<string, string> }> {
  const store = await siteStore(site, opts)
  let rendered: Rendered | undefined
  try {
    rendered = await renderToString({ store, root: site.root, url, prepare: site.prepare, layers: site.layers?.(store), prefer: opts.prefer ?? site.prefer, functions: site.functions, styles: opts.styles, sandboxes: sandboxesOf(site), hosts: site.hosts, siteCss: opts.siteCss })
    const attributes = site.documentAttributes?.(store) ?? {}
    return { ...rendered, attributes }
  } catch (e) {
    // What failed holds no runtime for the caller to dispose: its store goes here.
    if (rendered) rendered.runtime.dispose()
    else store.dispose?.()
    throw e
  }
}

/** A warm renderer of a site's addresses (src/server/warm.ts): its pages as renderSite renders them, from runtimes loaded once. */
export function siteRenderer(site: Site, opts: RenderSiteOptions = {}): WarmRenderer {
  return warmRenderer({
    root: site.root,
    load: () => siteStore(site, opts),
    prepare: site.prepare,
    layers: site.layers,
    prefer: site.prefer,
    functions: site.functions,
    styles: opts.styles,
    sandboxes: sandboxesOf(site),
    attributes: site.documentAttributes,
    hosts: site.hosts,
    recycle: opts.recycle,
  })
}

const indexOf = new WeakMap<Site, Promise<GraphIndex>>()

/** Every graph a site's page can name: the framework's ontology files, then the site's own. */
async function siteGraphIndex(site: Site): Promise<GraphIndex> {
  let index = indexOf.get(site)
  // A site that ships its subset loads it whole, first: only its own graphs are named.
  if (!index) indexOf.set(site, (index = namedGraphs(site).then((named) => graphIndex(site.subset ? named : { ...ontologyFiles(), ...named }))))
  return index
}

/** The build's index of what a node needs, as the client has it, and every graph in load order: for the graphs of pages rendered in place. */
async function boundIndex(site: Site): Promise<{ index: PageGraphsIndex; names: string[] }> {
  const index = await siteGraphIndex(site)
  return { index: encodePageGraphs({}, placedGraphs(index, (n) => n.startsWith('ontology/')), []), names: [...index.names] }
}

/**
 * The graphs a page rendered in place after another (nav:rendersInPlace) names: that page's, and
 * those of what its views are bound to (src/web/page-graphs.ts boundGraphs), as its client finds them.
 */
function inPlaceGraphs(bound: { index: PageGraphsIndex; names: string[] }, first: readonly string[], rendered: Awaited<ReturnType<typeof renderSite>>, root: string): string[] {
  const roots = new Set([root])
  const need = new Set([...first, ...boundGraphs(bound.index, rendered.runtime.store, (n) => rendered.projection.index.isShown(n, roots))])
  return bound.names.filter((n) => need.has(n))
}

/**
 * The graphs a page of a site needs for its first render (Site.pageGraphs), or undefined when it
 * needs all of them: those its render with function rules read (neededGraphs), when the page
 * rendered with only those is `html`, the page rendered with all of them. When it is not, the
 * patterns the rules read outside their traces are added (a diagram's links among its terms, read
 * untraced so a change of state does not lay it out again; a link into a node from another graph),
 * and the page is checked again.
 */
export async function pageGraphs(site: Site, url: string, html: string, opts: RenderSiteOptions = {}): Promise<string[] | undefined> {
  const index = await siteGraphIndex(site)
  const audited = new Map<string, AuditedRead>()
  const traced = await auditReads(
    (s, p, o, wide) => void audited.set(`${s} ${p} ${o} ${wide}`, [s, p, o, wide]),
    () => renderSite(site, url, { ...opts, styles: false, prefer: 'function' }),
  )
  let tries: string[][]
  // A live example's styles leave out the site's: the whole stylesheet, as the client has it, not the
  // part the page's own graphs compile to.
  let siteCss: string | undefined
  try {
    if (html.includes('data-sem-sandbox-styles')) siteCss = compileStyles(traced.runtime.store)
    // The safety layer always: live examples read their policy from it (src/sandbox.ts), outside any rule.
    // A site that ships its subset loads it whole, first.
    const always = [...(site.subset ? [] : ['ontology/core.ttl', 'ontology/layers/safety.ttl']), ...(site.pageGraphs?.always ?? [])]
    // What the trace records; then what rules read outside it; then the whole graph's triples with a
    // predicate, as the queries rules ran read them (a table of every component class), as their
    // open patterns do (the list of every shortcut), and as the views evaluated for a node do (a
    // query's results shown). Each only if the one before is not the page, and only where it adds
    // graphs: a page names the fewest that make it (#721).
    const need = (reads?: AuditedRead[]) => neededGraphs(index, traced.projection.engine, traced.runtime.store, always, reads)
    const reads = [...audited.values()]
    const upTo = (...wide: WideRead[]) => reads.map(([s, p, o, w]): AuditedRead => [s, p, o, w && wide.includes(w) ? w : undefined])
    tries = [need(), need(upTo()), need(upTo('query')), need(upTo('query', 'match')), need(upTo('query', 'match', 'view'))]
      .filter((t, i, all) => i === 0 || t.length > all[i - 1]!.length)
  } finally {
    traced.runtime.dispose()
  }
  for (const need of tries) {
    if (need.length === index.names.length) return undefined
    const only = await renderSite(site, url, { ...opts, styles: false, graphs: new Set(need), ...(siteCss !== undefined && { siteCss: () => siteCss! }) })
    only.runtime.dispose()
    if (only.html === html) return need
  }
  return undefined
}

/** The addresses of a site to render beforehand: its location's paths (routesOf), as Site.routes changes them. */
export async function siteRoutes(site: Site, opts: RenderSiteOptions = {}): Promise<string[]> {
  if (opts.single) return [opts.base ?? '/']
  const store = await siteStore(site, opts)
  const f = store.factory
  const r = { f, match: (s: Parameters<GraphStore['match']>[0], p: string | null, o: Parameters<GraphStore['match']>[2]) => store.match(s, p ? f.namedNode(p) : null, o, f.defaultGraph()) }
  const loc = readLocations(r).find((l) => l.root === site.root)
  const found = loc?.paths ? routesOf(r, loc) : [opts.base ?? '/']
  store.dispose?.()
  return site.routes ? site.routes(found) : found
}

/**
 * The addresses, grouped: those that differ only in a dimension shown in place
 * (nav:rendersInPlace: a reference's terms) are one group, rendered one after another in one
 * runtime; every other address is a group of its own.
 */
export async function siteRouteGroups(site: Site, opts: RenderSiteOptions = {}): Promise<string[][]> {
  const routes = await siteRoutes(site, opts)
  if (opts.single) return routes.map((r) => [r])
  const store = await siteStore(site, opts)
  const f = store.factory
  const r = { f, match: (s: Parameters<GraphStore['match']>[0], p: string | null, o: Parameters<GraphStore['match']>[2]) => store.match(s, p ? f.namedNode(p) : null, o, f.defaultGraph()) }
  const loc = readLocations(r).find((l) => l.root === site.root)
  const groups = new Map<string, string[]>()
  for (const route of routes) {
    const key = (loc && inPlaceKey(r, loc, route)) ?? route
    let g = groups.get(key)
    if (!g) groups.set(key, (g = []))
    g.push(route)
  }
  store.dispose?.()
  return [...groups.values()]
}

/** Load a site description: a module whose default export is a Site (semblance.config.ts). */
let tsx: Promise<unknown> | undefined

export async function loadSite(config: string): Promise<Site> {
  // The description and what it imports may be TypeScript Node cannot strip alone (Vite loads its
  // own config its own way): tsx loads them.
  await (tsx ??= import('tsx/esm/api').then((m) => m.register()))
  const mod = (await import(pathToFileURL(resolve(config)).href)) as { default?: Site; site?: Site }
  const site = mod.default ?? mod.site
  if (!site?.root) throw new Error(`${config} exports no site (export default defineSite({ root, graphs }))`)
  return site
}

export interface BuildOptions extends RenderSiteOptions {
  /** The site description's module (semblance.config.ts). */
  config: string
  /** The built client (Vite's outDir): its index.html is the template, and the pages are written there. */
  outDir: string
  /** The template, if not outDir/index.html. */
  template?: string
  /** More for each page's <head> (preloads). */
  head?: string
  /** The client's chunk for each named graph (Site.pageGraphs): a page preloads those it names. */
  graphChunks?: Record<string, string>
  /** Worker processes (default: up to 4, leaving a core free; SEMBLANCE_BUILD_WORKERS). */
  workers?: number
  /** Say what is happening. */
  log?: (line: string) => void
}

/**
 * A page's file under outDir: /docs/rules/ → docs/rules/index.html. A route with a segment `.` or
 * `..` (a slug from data, a Site.routes result) is refused: its page would be written elsewhere,
 * above outDir for `..`.
 */
export function pageFile(outDir: string, base: string, route: string): string {
  const path = route.startsWith(base) ? route.slice(base.length) : route.replace(/^\//, '')
  const segments = path.split('/').filter(Boolean)
  const dot = segments.find((s) => s === '.' || s === '..')
  if (dot !== undefined) throw new Error(`The route ${JSON.stringify(route)} has a segment "${dot}": no page is written for it`)
  const file = join(outDir, ...segments, 'index.html')
  const root = resolve(outDir)
  if (!resolve(file).startsWith(root + sep)) throw new Error(`The route ${JSON.stringify(route)} would write ${file}, outside ${outDir}`)
  return file
}

/**
 * Render every address of a site into the built client: one page per address (its HTML in the
 * mount element, taken over by the client), the stylesheet the pages link (semblance.css), and
 * 404.html: the client alone, which renders whatever address it finds. With `single`, the one
 * file is rendered at its own address, with the stylesheet inline.
 */
export async function buildSite(opts: BuildOptions): Promise<{ pages: number; ms: number; bytes: number }> {
  const t0 = performance.now()
  const log = opts.log ?? (() => {})
  const base = opts.base ?? '/'
  const templatePath = opts.template ?? join(opts.outDir, 'index.html')
  const template = readFileSync(templatePath, 'utf8')
  const site = await loadSite(opts.config)
  const groups = await siteRouteGroups(site, opts)
  const routes = groups.flat()
  if (!opts.single) {
    // Any address the build did not render: the client renders it (under the same policy).
    const notFound = template.replace(/<\/head>/i, () => `${opts.head ?? ''}</head>`)
    writeFileSync(join(opts.outDir, '404.html'), site.csp ? withCsp([notFound, ''], site.csp === true ? {} : site.csp)[0] : notFound)
  }
  const want = opts.workers ?? (Number(process.env.SEMBLANCE_BUILD_WORKERS) || Math.max(1, Math.min(4, availableParallelism() - 1)))
  const workers = Math.max(1, Math.min(want, Math.ceil(routes.length / 8)))
  log(`semblance: rendering ${routes.length} page${routes.length === 1 ? '' : 's'} with ${workers} worker${workers === 1 ? '' : 's'}`)
  const job = { config: resolve(opts.config), outDir: resolve(opts.outDir), template, head: opts.head ?? '', single: !!opts.single, base, graphChunks: opts.graphChunks }
  // The largest groups first, each to the worker with the least to do.
  const chunks: string[][][] = Array.from({ length: workers }, () => [])
  const load = new Array<number>(workers).fill(0)
  for (const g of [...groups].sort((a, b) => b.length - a.length)) {
    const i = load.indexOf(Math.min(...load))
    chunks[i]!.push(g)
    load[i]! += g.length > 1 ? 1 + (g.length - 1) / 4 : 1 // a page rendered in place costs about a quarter
  }
  let bytes = 0
  const results = await Promise.all(chunks.filter((c) => c.length).map((chunk, i) => (workers === 1 ? renderPages({ ...job, routes: chunk, styles: i === 0 }) : inWorker({ ...job, routes: chunk, styles: i === 0 }))))
  for (const r of results) bytes += r.bytes
  const css = results.find((r) => r.css !== undefined)?.css
  if (css !== undefined && !opts.single) writeFileSync(join(opts.outDir, 'semblance.css'), css)
  // What each page names, in one file: a client that moves to another page before it has every
  // graph takes in what that page needs first (demo/main.ts, src/slices.ts arrive).
  // And what a node placed later needs (an overlay opened, a tab chosen): the client takes that in
  // before it shows it.
  if (site.pageGraphs && !opts.single) {
    const index = await siteGraphIndex(site)
    const placed = placedGraphs(index, (n) => n.startsWith('ontology/'))
    const declaring = index.names.filter((n) => index.declaring.has(n))
    const named: Record<string, string[]> = Object.assign({}, ...results.map((r) => r.graphs))
    writeFileSync(join(opts.outDir, PAGE_GRAPHS_INDEX), JSON.stringify(encodePageGraphs(named, placed, declaring)))
    // A page that names none loads every graph, and a click on it takes in at once every graph not
    // in yet: said, so it is not found by its delay (#721).
    const unnamed = groups.map((g) => g[0]!).filter((r) => !(r in named))
    if (unnamed.length) log(`semblance: ${unnamed.length} page${unnamed.length === 1 ? ' names' : 's name'} no graphs (its client takes in every graph): ${unnamed.slice(0, 8).join(' ')}${unnamed.length > 8 ? ' …' : ''}`)
  }
  const ms = performance.now() - t0
  log(`semblance: ${routes.length} page${routes.length === 1 ? "" : "s"}, ${(bytes / 1024).toFixed(0)} KiB of HTML, in ${(ms / 1000).toFixed(1)} s`)
  return { pages: routes.length, ms, bytes }
}

export interface PagesJob {
  config: string
  outDir: string
  template: string
  head: string
  single: boolean
  base: string
  /** Groups of addresses: the first of each rendered from a fresh store, the rest in place after it. */
  routes: string[][]
  /** This worker compiles the stylesheet (one does). */
  styles: boolean
  /** The client's chunk for each named graph (Site.pageGraphs): a page preloads those it names. */
  graphChunks?: Record<string, string>
}

/** Render pages of a job here (a worker process does the same). */
export async function renderPages(job: PagesJob): Promise<{ bytes: number; css?: string; graphs: Record<string, string[]> }> {
  const site = await loadSite(job.config)
  // What a page rendered in place needs besides the page it follows: what its views are bound to (boundGraphs).
  const bound = site.pageGraphs && !job.single ? await boundIndex(site) : undefined
  let bytes = 0
  let css: string | undefined
  const named: Record<string, string[]> = {}
  const stylesheet: DocumentOptions['stylesheet'] = job.single ? 'inline' : { href: job.base + 'semblance.css' }
  const write = (route: string, html: string, rendered: Awaited<ReturnType<typeof renderSite>>, graphs?: string[]) => {
    const head = graphs ? job.head + pageGraphsMeta(graphs) + graphs.map((g) => job.graphChunks?.[g]).filter(Boolean).map((f) => `<link rel="modulepreload" crossorigin href="${job.base}${f}">`).join('') : job.head
    // One self-contained file (its scripts, styles and engine inline, opened from anywhere) carries no policy.
    const page = renderDocument(job.template, { ...rendered, html, css: job.single ? rendered.css : undefined }, { mount: site.mount, stylesheet, attributes: rendered.attributes, head, csp: job.single ? undefined : site.csp })
    const file = job.single ? join(job.outDir, 'index.html') : pageFile(job.outDir, job.base, route)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, page)
    bytes += page.length
  }
  for (const group of job.routes) {
    const [first, ...rest] = group
    const rendered = await renderSite(site, first!, { single: job.single, base: job.base, styles: job.single || (job.styles && css === undefined) })
    try {
      renderedWell(first!, rendered.errors)
      css ??= rendered.css
      // The graphs its client loads first (a page rendered in place after it gets them all).
      const graphs = site.pageGraphs && !job.single ? await pageGraphs(site, first!, rendered.html, { base: job.base }) : undefined
      write(first!, rendered.html, rendered, graphs)
      if (graphs) named[first!] = graphs
      // The rest of the group: the same runtime, moved to each address as a followed link moves it.
      const store = rendered.runtime.store
      const f = store.factory
      const r = { f, match: (s: Parameters<GraphStore['match']>[0], p: string | null, o: Parameters<GraphStore['match']>[2]) => store.match(s, p ? f.namedNode(p) : null, o, f.defaultGraph()) }
      const loc = readLocations(r).find((l) => l.root === site.root)
      for (const route of rest) {
        rendered.runtime.apply(followDelta(r, loc!, route))
        const html = serializeRoot(rendered.runtime, rendered.projection, site.root, { sandboxes: sandboxesOf(site), prefer: site.prefer, functions: site.functions, hosts: site.hosts })
        renderedWell(route, rendered.errors)
        write(route, html, rendered, graphs && bound && inPlaceGraphs(bound, graphs, rendered, site.root))
      }
    } finally {
      rendered.runtime.dispose()
    }
  }
  return { bytes, css, graphs: named }
}

/** A page whose rendering went wrong (Rendered.errors) is not written as if it worked: the build fails, saying why. */
function renderedWell(route: string, errors: Error[]): void {
  if (!errors.length) return
  const said = errors.splice(0).map((e) => e.message)
  throw new Error(`The page ${route} did not render cleanly:\n  ${[...new Set(said)].join('\n  ')}`)
}

// The worker beside this module: its source in this repository, its build in the package (lib/).
const workerPath = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './site-worker.ts' : './site-worker.js', import.meta.url))

/** Render a job's pages in a worker process: what it reports, or why it stopped before it did. */
export function inWorker(job: PagesJob, worker = workerPath): Promise<{ bytes: number; css?: string; graphs: Record<string, string[]> }> {
  return new Promise((resolveJob, reject) => {
    let settled = false
    const settle = (f: () => void) => {
      if (!settled) (settled = true), f()
    }
    // tsx loads the TypeScript sources in the worker as in this process.
    const child = fork(worker, [], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    child.once('message', (m: { ok: true; bytes: number; css?: string; graphs: Record<string, string[]> } | { ok: false; error: string }) => {
      settle(() => (m.ok ? resolveJob({ bytes: m.bytes, css: m.css, graphs: m.graphs }) : reject(new Error(m.error))))
      if (child.connected) child.disconnect()
    })
    child.once('error', (e) => settle(() => reject(e)))
    // Killed (an out-of-memory kill: code null and a signal), or gone without a word (code 0): either way, not done.
    child.once('exit', (code, signal) =>
      settle(() => reject(new Error(signal ? `A render worker was killed by ${signal} before it reported its pages` : `A render worker exited with code ${code} before it reported its pages`))),
    )
    child.send(job)
  })
}

// --- serving ----------------------------------------------------------------------------------

export interface HandlerOptions extends RenderSiteOptions {
  site: Site
  /** The built client: its files are served as they are, and its 404.html (else index.html) is the template. */
  assets: string
  /** The template, if not from assets. */
  template?: string
  /** Inline the stylesheet (with a single-file client build as the template: one self-contained response). */
  embed?: boolean
  /**
   * Render from runtimes loaded once (one per language) and moved to each request's address,
   * rather than from a fresh store per request (src/server/warm.ts): the same pages, for what an
   * address changes rather than a load and a first projection. Requests are rendered one at a time.
   */
  warm?: boolean
  /** Hear why a request was answered 500 (a render that threw, or did not render cleanly): by default console.error. */
  onError?: (e: unknown) => void
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }

/**
 * A request handler (the Fetch API's Request and Response: Node's own server through `listen`,
 * Deno, Bun, workers with a file binding): the built client's files as they are, and every other
 * address rendered for the request, from a fresh store, as the client's first render of it.
 */
export function createHandler(opts: HandlerOptions): (request: Request) => Promise<Response> {
  const assets = resolve(opts.assets)
  const templateFile = opts.template ?? [join(assets, '404.html'), join(assets, 'index.html')].find((f) => existsSync(f))
  if (!templateFile) throw new Error(`No template in ${assets} (build the client first)`)
  const template = readFileSync(templateFile, 'utf8')
  const base = opts.base ?? '/'
  const csp = opts.site.csp === true ? {} : opts.site.csp || undefined
  // The stylesheet: rendered once, by the first request that asks (those that ask meanwhile wait for it).
  let css: Promise<string | undefined> | undefined
  const stylesheet = () =>
    (css ??= renderSite(opts.site, base, { ...opts, styles: true }).then(
      (r) => (r.runtime.dispose(), r.css),
      (e) => {
        css = undefined
        throw e
      },
    ))
  const warm = opts.warm ? siteRenderer(opts.site, { ...opts, styles: !!opts.embed }) : undefined
  const log = opts.onError ?? ((e: unknown) => console.error(e))
  return async (request) => {
    try {
      return await respond(request)
    } catch (e) {
      // Logged on the server; the client is told no more than that it failed (no stack, no paths).
      log(e)
      return new Response('Internal Server Error', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
  }
  async function respond(request: Request): Promise<Response> {
    const url = new URL(request.url)
    let path: string
    try {
      path = decodeURIComponent(url.pathname)
    } catch {
      // Not UTF-8 when decoded (GET /%ff): no address of the site.
      return new Response('Bad Request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
    const file = resolve(assets, '.' + (path.startsWith(base) ? '/' + path.slice(base.length) : path))
    if (file.startsWith(assets + sep) && extname(file) && extname(file) !== '.html' && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': /-[\w-]{8,}\.\w+$/.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=600' } })
    }
    if (path === base + 'semblance.css' && !opts.embed) {
      return new Response(await stylesheet(), { headers: { 'content-type': 'text/css', 'cache-control': 'public, max-age=600' } })
    }
    const address = url.pathname + url.search
    const rendered = warm ? await warm.render(address) : await renderSite(opts.site, address, { ...opts, styles: !!opts.embed }).then((r) => (r.runtime.dispose(), r))
    // Rendered only as far as it could be: not served as a page that worked.
    if (rendered.errors.length) throw new AggregateError(rendered.errors, `${address} did not render cleanly: ${rendered.errors.map((e) => e.message).join('; ')}`)
    const page = renderDocument(template, rendered, { mount: opts.site.mount, stylesheet: opts.embed ? 'inline' : { href: base + 'semblance.css' }, attributes: rendered.attributes, csp })
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }
    // The policy as a header too: a <meta> cannot carry frame-ancestors or report-uri. The same hashes.
    if (csp) headers['content-security-policy'] = contentSecurityPolicy({ ...csp, hashes: [...(csp.hashes ?? []), ...inlineScriptHashes(page)], styleHashes: [...(csp.styleHashes ?? []), ...inlineStyleHashes(page)] })
    return new Response(page, { status: rendered.status, headers })
  }
}

/** Serve a Fetch-style handler with Node's own HTTP server. */
export async function listen(handler: (request: Request) => Promise<Response>, port = 3000, host = 'localhost'): Promise<import('node:http').Server> {
  const { createServer } = await import('node:http')
  const server = createServer(async (req, res) => {
    try {
      const request = new Request(`http://${req.headers.host ?? host}${req.url ?? '/'}`, { method: req.method, headers: req.headers as Record<string, string> })
      const response = await handler(request)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (e) {
      // Logged here; the client is told no more than that it failed (no stack, no paths).
      console.error(e)
      if (res.headersSent) res.destroy()
      else res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Internal Server Error')
    }
  })
  await new Promise<void>((ok) => server.listen(port, host, ok))
  return server
}
