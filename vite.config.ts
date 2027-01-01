import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { defineConfig } from 'vitest/config'
import packageJson from './package.json' with { type: 'json' }
import reactPackageJson from './packages/react/package.json' with { type: 'json' }
import rustPackageJson from './packages/rdf-engine-rust/package.json' with { type: 'json' }
import watPackageJson from './packages/rdf-engine-wat/package.json' with { type: 'json' }
import { type Manifest, sourceAliases } from './scripts/package-exports.ts'
import { semblance } from './src/node/vite.ts'

const semblancePackage = packageJson as Manifest
const reactPackage = reactPackageJson as Manifest

const here = import.meta.dirname

// The engine packages' modules in this repository point at rdf-engine/build/ (npm run engine:build).
const enginePackages = ([[watPackageJson, 'wat'], [rustPackageJson, 'rust']] as const).flatMap(([manifest, kind]) =>
  sourceAliases(manifest as Manifest, resolve(here, `packages/rdf-engine-${kind}/src`), { './wasm': resolve(here, `rdf-engine/build/${kind}.wasm`) }),
)

// /llms.txt, /llms-full.txt and the Markdown pages under /llms/ (scripts/gen-llms.ts), generated
// from the graph: emitted into the build, and served by the dev server (again after a .ttl changes).
function llms(): Plugin {
  const generate = async () => (await import('./scripts/gen-llms.ts')).generateLlms()
  let files: Promise<Map<string, string>> | undefined
  return {
    name: 'semblance-llms',
    configureServer(server) {
      server.watcher.on('change', (path) => {
        if (path.endsWith('.ttl') || path.endsWith('docs/USING.md')) files = undefined
      })
      server.middlewares.use(async (req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split(/[?#]/)[0]!).slice(1)
        if (path !== 'llms.txt' && path !== 'llms-full.txt' && !path.startsWith('llms/')) return next()
        const content = (await (files ??= generate())).get(path)
        if (content === undefined) return next()
        res.setHeader('Content-Type', `${path.endsWith('.md') ? 'text/markdown' : 'text/plain'}; charset=utf-8`)
        res.end(content)
      })
    },
    async generateBundle() {
      for (const [fileName, source] of await generate()) this.emitFile({ type: 'asset', fileName, source })
    },
  }
}

// The change log (src/changes/records.ts): the change files and what git says about them, as Turtle
// the client imports (virtual:semblance-changes) and as an Atom feed (/changes.atom). Made again when a
// change file or ontology/versions.ttl changes while the dev server runs.
function changes(): Plugin {
  const ID = 'virtual:semblance-changes'
  const RESOLVED = '\0' + ID
  let records: string | undefined
  const turtle = async () => (records ??= (await import('./src/changes/records.ts')).changeRecords())
  const atom = async () => (await import('./src/changes/atom.ts')).changesAtom(await turtle(), 'https://semblance.dev/')
  return {
    name: 'semblance-changes',
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    async load(id) {
      return id === RESOLVED ? `export default ${JSON.stringify(await turtle())}` : undefined
    },
    configureServer(server) {
      server.watcher.on('change', (path) => {
        if (!path.includes('/ontology/changes/') && !path.endsWith('/ontology/versions.ttl')) return
        records = undefined
        const module = server.moduleGraph.getModuleById(RESOLVED)
        if (module) server.moduleGraph.invalidateModule(module)
      })
      server.middlewares.use(async (req, res, next) => {
        if ((req.url ?? '').split(/[?#]/)[0] !== '/changes.atom') return next()
        res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8')
        res.end(await atom())
      })
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'changes.atom', source: await atom() })
    },
  }
}

// `vite build --mode single` produces one self-contained HTML file (JS, CSS,
// ontologies and the Oxigraph WASM inlined) in dist-single/.
export default defineConfig(({ command, mode }) => ({
  root: 'demo',
  // The packages in this repository by their names, as an app that installed them imports them.
  // Every entry of their exports maps to its source (scripts/package-exports.ts), never to lib/.
  resolve: {
    alias: [...sourceAliases(semblancePackage, here), ...sourceAliases(reactPackage, resolve(here, 'packages/react/src')), ...enginePackages],
  },
  // The site is served from its domain's root (semblance.dev): its pages are paths (/docs/rules/),
  // so assets are addressed from the root (SEMBLANCE_BASE for another path). The single file
  // routes by fragment, so its URLs stay relative.
  base: command === 'build' && mode === 'single' ? './' : (process.env.SEMBLANCE_BASE ?? '/'),
  // Cross-origin isolation gives performance.now() microsecond resolution
  // (otherwise browsers coarsen it to ~100µs), which the benchmarks need.
  server: {
    fs: { allow: [resolve(here)] },
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  },
  // Pre-bundling would break Oxigraph's wasm-bindgen glue.
  optimizeDeps: { exclude: ['oxigraph'] },
  // Every page of the site is rendered at build time (semblance.config.ts) and taken over by the
  // client; the single file is rendered too, with everything inline. What it shows that Semblance did
  // not make has a guard of its own (scripts/unmanaged-check.ts), not the plugin's check.
  plugins: [llms(), changes(), ...(mode === 'single' ? [viteSingleFile({ removeViteModuleLoader: true })] : []), semblance({ config: resolve(here, 'semblance.config.ts'), check: false })],
  build: {
    outDir: resolve(here, mode === 'single' ? 'dist-single' : 'dist'),
    emptyOutDir: true,
    target: 'es2023',
    // Browsers with light-dark(): the color scheme picks the side, as in the compiled theme. Lowered
    // for older ones, it would read a switch only the minifier's own rules set, not data-sem-color-scheme.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
    assetsInlineLimit: mode === 'single' ? Number.MAX_SAFE_INTEGER : undefined,
  },
  // Integration tests mount the whole demo; with two runs sharing the machine (scripts/test-queue.sh)
  // the largest (the chat and network examples, from-scratch engine checks) take over a minute.
  // Speed is guarded by the cost tests' work counters, not by this limit.
  test: { root: here, include: ['test/**/*.test.ts'], setupFiles: ['test/setup.ts'], testTimeout: 180_000 },
}))
