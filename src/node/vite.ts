// The Vite plugin that renders a site's pages at build time (docs/SSR.md): after the client is
// built, every address of the site (its location's paths, src/node/site.ts) becomes a page of its
// own, already rendered, which the client takes over without rendering it again (with preload,
// the pages' <head> also preloads the client's modules and the engine's WASM). In a single-file
// build (vite-plugin-singlefile) the one file is rendered, with the stylesheet inline.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ResolvedConfig } from 'vite'
import { buildSite, loadSite, siteOntology } from './site.ts'
import { createStore } from './stores.ts'
import { minifyTurtle } from './turtle-min.ts'

export interface SemblancePluginOptions {
  /** The site description's module (default semblance.config.ts in the working directory). */
  config?: string
  /** One self-contained file (default: when the build's mode is "single"). */
  single?: boolean
  /**
   * Preload, in every page's head, the modules the first moments need and the engine's WASM
   * (preloadAssets). Off by default: they then share the network with the stylesheet the first
   * paint waits for. On a throttled phone, semblance.dev painted at 1.9 s with them and 0.9 s
   * without, and was interactive 0.6 s sooner with them.
   */
  preload?: boolean
  /** Assets to preload besides the modules, with preload (default: Semblance's WASM engine and the app's ontology). */
  preloadAssets?: RegExp
  /** Worker processes for rendering (see BuildOptions.workers). */
  workers?: number
  /**
   * Whether HTML of the app's own (`semblance check`, src/check/html.ts) fails the build, and is said in
   * the dev server's terminal (default: true).
   */
  check?: boolean
}

const NAME = 'semblance-ssr'

interface Chunk {
  type: 'chunk'
  fileName: string
  isEntry: boolean
  imports: string[]
  dynamicImports: string[]
  facadeModuleId?: string | null
}

const ontologyDir = fileURLToPath(new URL('../../ontology/', import.meta.url))

/** The module the plugin serves: the part of the ontology the site's graphs use (Site.subset), or undefined. */
export const ONTOLOGY_MODULE = 'virtual:semblance/ontology'

/**
 * Render every page of the site after the client build (`vite build`); and bundle the framework's
 * ontology without its comments and indentation (the same triples, a fifth fewer bytes).
 */
export function semblance(opts: SemblancePluginOptions = {}): Plugin[] {
  const turtle: Plugin = {
    name: NAME + ':ontology',
    apply: 'build',
    enforce: 'pre',
    load(id) {
      const [path, query] = id.split('?')
      if (query !== 'raw' || !path!.endsWith('.ttl') || !path!.startsWith(ontologyDir) || path!.includes(sep + 'vendor' + sep)) return null
      return `export default ${JSON.stringify(minifyTurtle(readFileSync(path!, 'utf8')))}`
    },
  }
  return [turtle, linked(), subset(opts), site(opts), checked(opts)]
}

/** Set by the `semblance build` command, which says the whole of the check itself. */
export const CHECKING = Symbol.for('semblance.checking')

/** HTML of the app's own fails `vite build`, and is said in the dev server's terminal, at its start and after each edit. */
function checked(opts: SemblancePluginOptions): Plugin {
  const path = resolve(opts.config ?? 'semblance.config.ts')
  let disabled = false
  const refused = async () => (existsSync(path) ? (await import('../check/cli.ts')).refusals(path) : [])
  const plugin: Plugin = {
    name: NAME + ':check',
    configResolved(c) {
      disabled = opts.check === false || !!c.build.ssr || c.plugins.find((p) => p.name === NAME + ':check') !== plugin
    },
    async buildStart() {
      if (disabled || this.meta.watchMode || (globalThis as Record<symbol, unknown>)[CHECKING]) return
      const lines = await refused()
      if (lines.length) this.error(lines.join('\n'))
    },
    configureServer(server) {
      if (disabled) return
      let last = ''
      let timer: ReturnType<typeof setTimeout> | undefined
      const look = () => {
        clearTimeout(timer)
        timer = setTimeout(async () => {
          const text = (await refused().catch(() => [])).join('\n')
          if (text && text !== last) server.config.logger.error(text)
          else if (!text && last) server.config.logger.info("semblance: no HTML of the app's own is left.")
          last = text
        }, 200)
      }
      look()
      server.watcher.on('change', look)
      server.httpServer?.once('close', () => clearTimeout(timer))
    },
  }
  return plugin
}

/**
 * The real folders of the `node_modules` a project reaches from `root` (it and each folder above
 * it) that are links to somewhere else, such as a git worktree's link to the main checkout's. The
 * dev server resolves a module through the link to its real path, and serves it only from an
 * allowed folder (`server.fs.allow`), which the project's own folder no longer contains: these
 * are the folders to allow as well.
 */
export function linkedModules(root: string): string[] {
  const found: string[] = []
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const modules = join(dir, 'node_modules')
    if (existsSync(modules)) {
      const real = realpathSync(modules)
      if (real !== join(realpathSync(dir), 'node_modules') && !found.includes(real)) found.push(real)
    }
    if (dirname(dir) === dir) return found
  }
}

/**
 * The dev server serves what a linked `node_modules` holds (linkedModules): engines' WASM, fonts,
 * any module resolved through the link. Added to the project's allowed folders, or to Vite's
 * default (the workspace's root) when it states none.
 */
function linked(): Plugin {
  return {
    name: NAME + ':linked-modules',
    apply: 'serve',
    async config(user) {
      const root = resolve(user.root ?? '.')
      const extra = linkedModules(root)
      if (extra.length === 0) return
      if (user.server?.fs?.allow) return { server: { fs: { allow: extra } } }
      // Imported here, not at the top: Vite is an optional peer, and ./node is used without it.
      const { searchForWorkspaceRoot } = await import('vite')
      return { server: { fs: { allow: [searchForWorkspaceRoot(root), ...extra] } } }
    },
  }
}

/** Statements per Jelly frame of the app's ontology: the slice a page reads between yielding (about a millisecond on a desktop). */
export const ONTOLOGY_FRAME_ROWS = 1024

/** An ontology's Turtle as the Jelly the client reads (src/web/load.ts loadStoreInSlices), frame by frame. */
export function ontologyJelly(turtle: string): Uint8Array {
  const store = createStore('wat')
  try {
    store.loadTurtle(turtle)
    return store.dumpJelly!(undefined, { frameRows: ONTOLOGY_FRAME_ROWS })
  } finally {
    store.dispose?.()
  }
}

/**
 * `virtual:semblance/ontology`: the part of the framework's ontology the site's graphs use
 * (docs/SUBSET.md), for mount's `ontology`; undefined when the site ships it whole. It is a Jelly file
 * of its own (an asset, out of the bundle), whose fetch the module starts when it is imported, in
 * parallel with the engine's; mount reads it frame by frame as it arrives, yielding to the page
 * between slices. Computed when first imported, again when a Turtle file changes (in the dev server).
 */
function subset(opts: SemblancePluginOptions): Plugin {
  const id = '\0' + ONTOLOGY_MODULE
  let cacheDir = resolve('node_modules/.vite')
  return {
    name: NAME + ':subset',
    configResolved(c) {
      cacheDir = c.cacheDir
    },
    resolveId: (source) => (source === ONTOLOGY_MODULE ? id : null),
    async load(source) {
      if (source !== id) return null
      // A fresh description each time: the dev server computes it again after an edit.
      const site = { ...(await loadSite(resolve(opts.config ?? 'semblance.config.ts'))) }
      const found = await siteOntology(site)
      if (!found) return 'export default undefined'
      // Written where Vite keeps its cache, named by its content; imported by URL, so the build emits
      // it as an asset (hashed) and the dev server serves it.
      const bytes = ontologyJelly(found.turtle)
      const dir = join(cacheDir, 'semblance')
      const file = join(dir, `ontology-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.jelly`)
      if (!existsSync(file)) mkdirSync(dir, { recursive: true }), writeFileSync(file, bytes)
      return `import jelly from ${JSON.stringify(file + '?url')}
export default { jelly, response: typeof document === 'undefined' ? undefined : fetch(jelly) }`
    },
    configureServer(server) {
      server.watcher.on('change', (file) => {
        if (!file.endsWith('.ttl')) return
        const mod = server.moduleGraph.getModuleById(id)
        if (mod) server.moduleGraph.invalidateModule(mod), server.ws.send({ type: 'full-reload' })
      })
    },
  }
}

function site(opts: SemblancePluginOptions): Plugin {
  let config: ResolvedConfig
  let head = ''
  let disabled = false
  /** The chunk of each graph a client imports on its own (`ontology/<file>`, `demo/gallery/<file>`: by path from the project). */
  let graphChunks: Record<string, string> = {}
  let generated = false
  const plugin: Plugin = {
    name: NAME,
    apply: 'build',
    enforce: 'post',
    configResolved(c) {
      config = c
      // Added twice (the CLI adds it to a config that has it): the first one does the work.
      disabled = c.plugins.find((p) => p.name === NAME) !== plugin
    },
    generateBundle(_, bundle) {
      generated = true
      if (disabled || config.build.ssr) return
      // A Turtle file imported on its own (?raw, lazily) is a chunk a page can preload by its graph's
      // name: the framework's `ontology/<file>`, the app's by its path from the site description's folder.
      const project = dirname(resolve(opts.config ?? 'semblance.config.ts')) + sep
      graphChunks = {}
      for (const o of Object.values(bundle) as unknown as Chunk[]) {
        const id = o.type === 'chunk' ? o.facadeModuleId?.split('?')[0] : undefined
        if (!id?.endsWith('.ttl')) continue
        const name = id.startsWith(ontologyDir) ? 'ontology/' + id.slice(ontologyDir.length) : id.startsWith(project) ? id.slice(project.length) : undefined
        if (name) graphChunks[name.split(sep).join('/')] = o.fileName
      }
      if (!opts.preload) return
      const base = config.base.startsWith('/') ? config.base : '/'
      const chunks = Object.values(bundle).filter((o) => o.type === 'chunk') as unknown as Chunk[]
      const entry = chunks.find((c) => c.isEntry)
      if (!entry) return
      // The entry's static imports, and those of the modules it imports dynamically at once (a
      // boot module that picks the app), are what the first moments need.
      const byName = new Map(chunks.map((c) => [c.fileName, c]))
      const wanted = new Set<string>()
      const add = (name: string) => {
        const c = byName.get(name)
        if (!c || wanted.has(name)) return
        wanted.add(name)
        c.imports.forEach(add)
      }
      entry.imports.forEach(add)
      for (const d of entry.dynamicImports) add(d)
      const assets = Object.values(bundle).filter((o) => o.type === 'asset' && (opts.preloadAssets ?? /(^|\/)(wat-[\w-]+\.wasm|ontology-[\w-]+\.jelly)$/).test(o.fileName))
      head =
        [...wanted].map((f) => `<link rel="modulepreload" crossorigin href="${base}${f}">`).join('') +
        assets.map((a) => `<link rel="preload" as="fetch"${a.fileName.endsWith('.wasm') ? ' type="application/wasm"' : ''} crossorigin href="${base}${a.fileName}">`).join('')
    },
    async closeBundle() {
      // A build that failed before the bundle was written closes too: no pages to render, and its own error shows.
      if (!generated || disabled || !config || config.build.ssr) return
      const single = opts.single ?? config.mode === 'single'
      const outDir = resolve(config.root, config.build.outDir)
      const base = config.base.startsWith('/') ? config.base : '/'
      await buildSite({
        config: resolve(opts.config ?? 'semblance.config.ts'),
        outDir,
        single,
        base,
        // A single file has everything inline already: nothing to preload.
        head: single ? '' : head,
        // With preloads, each page preloads the graphs it names too (they share the network with
        // the stylesheet: on a throttled phone the first paint waited 4.5 s for them, not 1.8 s).
        graphChunks: opts.preload ? graphChunks : undefined,
        workers: opts.workers,
        log: (line) => config.logger.info(line),
      })
    },
  }
  return plugin
}
