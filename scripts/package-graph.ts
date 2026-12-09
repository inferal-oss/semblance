// What a packed package needs from outside itself, and what each of its entries exports at run time
// (scripts/pack-check.ts, #624). esbuild (a dependency of tsx, the core's own dependency) follows the
// package's relative imports from an entry, as a bundler would, and reports every import that leaves
// the package and the names the entry exports.
import { builtinModules } from 'node:module'
import { relative, resolve } from 'node:path'
import { build } from 'esbuild'
import type { Conditions } from './package-exports.ts'

export interface PackageManifest {
  name: string
  exports?: Record<string, Conditions>
  bin?: Record<string, string>
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

/** A package imported by a module of the package, and how. */
export interface Use {
  /** The importing file, relative to the package. */
  from: string
  specifier: string
  /** The package the specifier names (`@scope/name` or `name`). */
  package: string
  /** `import(...)`: evaluated only when reached, so an optional peer may be imported this way. */
  dynamic: boolean
  /**
   * The importing module loads whenever an entry does: a chain of static imports leads to it from a
   * module nothing imports (an export's file, a bin's build). One behind an `import()` loads only
   * when that runs.
   */
  eager: boolean
}

const builtins = new Set(builtinModules)
const isBuiltin = (s: string) => s.startsWith('node:') || builtins.has(s.split('/')[0]!)
const packageOf = (s: string) => (s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]!)

/**
 * The modules reachable from `files` (of the package at `dir`) through relative imports: the packages
 * they import, and the names each of `files` exports (paths relative to `dir`). Give every JavaScript
 * file the package ships, and a module reached only through a computed `import()` (a bin's build) is
 * covered too.
 */
export async function analyse(dir: string, files: string[]): Promise<{ uses: Use[]; exports: Map<string, string[]> }> {
  const result = await build({
    entryPoints: files,
    absWorkingDir: dir,
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'neutral',
    // Every bare specifier stays an import: it is what the manifest has to provide.
    packages: 'external',
    external: ['node:*', ...builtinModules],
    // Assets the modules reference by URL or import (engine builds, the ontology) are not code.
    loader: { '.wasm': 'empty', '.ttl': 'empty', '.jelly': 'empty', '.css': 'empty', '.json': 'json' },
    outdir: 'out',
    outbase: '.',
    logLevel: 'silent',
    // The package as installed: no tsconfig of this repository (its paths map the packages to src/).
    tsconfigRaw: '{}',
  })
  const inputs = result.metafile.inputs
  // What loads with an entry: static imports from the modules nothing imports.
  const imported = new Set(Object.values(inputs).flatMap((i) => i.imports.filter((x) => !x.external).map((x) => x.path)))
  const eager = new Set<string>()
  const queue = Object.keys(inputs).filter((f) => !imported.has(f))
  while (queue.length) {
    const f = queue.pop()!
    if (eager.has(f)) continue
    eager.add(f)
    for (const i of inputs[f]?.imports ?? []) if (!i.external && i.kind !== 'dynamic-import') queue.push(i.path)
  }
  const uses: Use[] = []
  for (const [file, input] of Object.entries(inputs)) {
    for (const i of input.imports) {
      if (!i.external || isBuiltin(i.path) || i.path.startsWith('virtual:')) continue
      uses.push({ from: relative(dir, resolve(dir, file)), specifier: i.path, package: packageOf(i.path), dynamic: i.kind === 'dynamic-import', eager: eager.has(file) })
    }
  }
  const exports = new Map<string, string[]>()
  for (const o of Object.values(result.metafile.outputs)) if (o.entryPoint) exports.set(relative(dir, resolve(dir, o.entryPoint)), o.exports)
  return { uses, exports }
}

/** Why the manifest does not provide what a module imports at run time, or undefined when it does. */
export function unprovided(manifest: PackageManifest, use: Use): string | undefined {
  const p = use.package
  if (p === manifest.name || manifest.dependencies?.[p]) return undefined
  if (manifest.peerDependencies?.[p]) {
    if (!manifest.peerDependenciesMeta?.[p]?.optional || use.dynamic || !use.eager) return undefined
    return `${use.from} loads with an entry and imports the optional peer ${p} statically (only behind an import() that handles its absence)`
  }
  return `${use.from} imports ${use.specifier}, which ${manifest.name} does not depend on`
}

/** An export's target for a set of conditions, as Node and bundlers resolve it: the first that matches, in order. */
export function resolveConditions(value: Conditions | undefined, conditions: string[]): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'default' || conditions.includes(key)) {
      const found = resolveConditions(inner, conditions)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** The conditions a consumer resolves an export with: Node's, and a bundler's for the browser. */
export const CONDITIONS = { node: ['node', 'import'], default: ['import', 'browser'] } as const

/** The JavaScript entries of a package (every export under both conditions, and its bins), without duplicates. */
export function entries(manifest: PackageManifest): { key: string; condition: keyof typeof CONDITIONS; file: string; types?: string }[] {
  const out: { key: string; condition: keyof typeof CONDITIONS; file: string; types?: string }[] = []
  for (const [key, value] of Object.entries(manifest.exports ?? {})) {
    if (key.includes('*') || key === './package.json') continue
    for (const condition of ['node', 'default'] as const) {
      const file = resolveConditions(value, [...CONDITIONS[condition]])
      if (!file || !/\.m?js$/.test(file)) continue
      const types = resolveConditions(value, ['types', ...CONDITIONS[condition]])
      out.push({ key, condition, file, types: types?.endsWith('.d.ts') ? types : undefined })
    }
  }
  for (const file of Object.values(manifest.bin ?? {})) out.push({ key: `bin ${file}`, condition: 'node', file })
  return out
}
