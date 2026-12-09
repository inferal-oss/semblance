// Facts the prose states about the code stay true (#624; AGENTS.md, "State a changing fact once"):
// the changelog's newest entry states the engines' ABI the host expects, and every repository path,
// relative link and `npm run` script the Markdown names exists. The engine ABI once read 3 in the
// changelog, 2 in AGENTS.md and 4 in the code, and docs/IVM.md named files that had gone.
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ABI_VERSION } from '../rdf-engine/host/engine.ts'

const root = join(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

/** The Markdown the repository publishes or works by. */
const DOCS = globSync(['*.md', 'docs/*.md', 'rdf-engine/*.md', 'packages/*/README.md', 'examples/*/README.md', '.agents/skills/*/SKILL.md'], { cwd: root }).sort()

/** A document without its fenced code (examples, whose paths are a reader's own). */
const prose = (md: string) => md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')

/**
 * Of the given paths, those git ignores: build output (`rdf-engine/build/`, `packages/react/lib/`), which a
 * checkout has only once it is built. A path inside one is ignored too.
 */
const ignored = (paths: string[]): Set<string> => {
  if (paths.length === 0) return new Set()
  // check-ignore exits 1 when it matches none.
  const out = (() => {
    try {
      return execFileSync('git', ['check-ignore', '--stdin'], { cwd: root, input: paths.join('\n'), encoding: 'utf8' })
    } catch (e) {
      if ((e as { status?: number }).status === 1) return ''
      throw e
    }
  })()
  return new Set(out.split('\n').filter(Boolean))
}

/** The repository's top-level directories a path in the prose starts from. */
const TOP = /^(src|test|scripts|docs|ontology|demo|rdf-engine|bin|examples|packages|layout-solver|bench|\.agents|\.github)\//

describe('facts the docs state', () => {
  it("the changelog's newest version states the engine ABI the host expects (ABI_VERSION)", () => {
    // The newest entry that names a version (an "Unreleased" heading above it collects what comes next).
    const entry = read('CHANGELOG.md').split(/^## /m).find((e) => /^\d/.test(e)) ?? ''
    const stated = [...entry.matchAll(/^Engine ABI: (\d+)\./gm)].map((m) => Number(m[1]))
    expect({ entry: entry.split('\n')[0], stated }).toEqual({ entry: entry.split('\n')[0], stated: [ABI_VERSION] })
  })

  it('every repository path in backquotes names a file or directory that exists, is build output, or says it has gone', () => {
    const missing: { doc: string; named: string; path: string }[] = []
    for (const doc of DOCS) {
      const text = prose(read(doc))
      for (const m of text.matchAll(/`([^`\s]+)`/g)) {
        // `src/x.ts:12`, `docs/SSR.md#section`, `scripts/a.ts,` name the file.
        const path = m[1]!.replace(/[:#].*$/, '').replace(/[.,;)]$/, '')
        // Patterns and placeholders (`ontology/changes/<slug>.ttl`, `test/*-cost`) name no one file.
        if (!TOP.test(path) || /[*<>{}$]/.test(path)) continue
        // A path written as history says so right after it: "`src/view/recognize.ts` (since replaced by …)".
        const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 40)
        if (!existsSync(join(root, path)) && !/^[\s,(]*since (replaced|removed)/.test(after)) missing.push({ doc, named: m[1]!, path })
      }
    }
    // Build output is named as it is once built (#667): a path git ignores, in a directory that exists,
    // whether or not this checkout has built it. `packages/react/lib/` passes; `packages/reakt/lib/` does not.
    // Each directory on the way, with its slash (git matches `build/` only to a directory), then the path
    // as a file and as a directory (`rdf-engine/build` is written without its slash).
    const prefixes = (path: string) => {
      const parts = path.split('/').filter(Boolean)
      const whole = parts.join('/')
      return [...parts.slice(0, -1).map((_, i) => `${parts.slice(0, i + 1).join('/')}/`), whole, `${whole}/`]
    }
    const isIgnored = ignored([...new Set(missing.flatMap((m) => prefixes(m.path)))])
    const built = (path: string) => {
      const first = prefixes(path).find((p) => isIgnored.has(p))
      return first !== undefined && existsSync(join(root, dirname(first)))
    }
    expect(missing.filter((m) => !built(m.path)).map((m) => `${m.doc}: ${m.named}`)).toEqual([])
  })

  it('every relative link resolves', () => {
    const missing: string[] = []
    for (const doc of DOCS) {
      // Links inside code spans are examples of Markdown, not links.
      const text = prose(read(doc)).replace(/`[^`\n]*`/g, '')
      for (const m of text.matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)) {
        const path = m[1]!.replace(/#.*$/, '')
        if (!existsSync(join(root, dirname(doc), path))) missing.push(`${doc}: ${m[1]}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('every `npm run` script named is one a package.json of the repository defines', () => {
    const scripts = new Set(
      globSync(['package.json', 'packages/*/package.json', 'examples/*/package.json'], { cwd: root }).flatMap((p) => Object.keys((JSON.parse(read(p)) as { scripts?: object }).scripts ?? {})),
    )
    const missing: string[] = []
    for (const doc of DOCS) for (const m of read(doc).matchAll(/npm run ([\w:.-]+)/g)) if (!scripts.has(m[1]!)) missing.push(`${doc}: npm run ${m[1]}`)
    expect(missing).toEqual([])
  })
})
