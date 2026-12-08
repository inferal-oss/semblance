// What a package's manifest names (scripts/build-package.ts, scripts/pack-check.ts): the one list
// of its entries is its `exports` (and `bin`).

/** An export's target: a file, or conditions (`types`, `node`, `default`), which may nest (`./views` per platform). */
export type Conditions = string | { [condition: string]: Conditions }

export interface Manifest {
  name: string
  exports: Record<string, Conditions>
  bin?: Record<string, string>
}

/** Every file an export's conditions name, nested ones included. */
const files = (value: Conditions): string[] => (typeof value === 'string' ? [value] : Object.values(value).flatMap(files))

/** Every file target of a package's exports, as written (`./lib/src/index.js`); wildcards and ./package.json left out. */
export function targets(manifest: Manifest): string[] {
  const out: string[] = []
  for (const [key, value] of Object.entries(manifest.exports)) {
    if (key === './package.json') continue
    for (const target of files(value)) if (!target.includes('*')) out.push(target)
  }
  return out
}

/**
 * Aliases from a package's entries to their sources, for Vite and Vitest in this repository: the
 * output an export names (`./lib/src/web/index.js`) is built from the same path under `sources`
 * (`src/web/index.ts`). `files` gives the source of an entry that is not built from one (an engine
 * package's `./wasm`: the build in rdf-engine/build/); declarations-only entries need none.
 */
export function sourceAliases(manifest: Manifest, sources: string, files: Record<string, string> = {}): { find: RegExp; replacement: string }[] {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  const aliases: { find: RegExp; replacement: string }[] = []
  for (const [key, value] of Object.entries(manifest.exports)) {
    // The browser's target (`default`), else the only one there is (`./migrate` is Node's alone).
    const pick = (v: Conditions | undefined) => (typeof v === 'string' ? v : undefined)
    const target = typeof value === 'string' ? value : (pick(value.default) ?? pick(value.node))
    const name = manifest.name + key.slice(1)
    if (files[key]) {
      aliases.push({ find: new RegExp(`^${escape(name)}$`), replacement: files[key] })
      continue
    }
    if (key === './package.json' || !target?.startsWith('./lib/')) continue
    const source = sources.replace(/\/?$/, '/') + target.slice('./lib/'.length).replace(/\.js$/, '.ts')
    if (key.includes('*')) aliases.push({ find: new RegExp(`^${escape(name).replace('\\*', '(.+)')}$`), replacement: source.replace('*', '$1') })
    else aliases.push({ find: new RegExp(`^${escape(name)}$`), replacement: source })
  }
  return aliases
}
