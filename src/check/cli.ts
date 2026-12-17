// `semblance check` (#706), and what `semblance build` says when it is done: the site's graphs and
// the files its page loads, checked (check.ts), and the shapes' results of rendering it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MOD, NS, VAL } from '../ns.ts'
import { ontologySources } from '../node/load.ts'
import { loadSite, namedGraphs, renderSite } from '../node/site.ts'
import type { Site } from '../server/site.ts'
import { compactIri } from '../prefixes.ts'
import { turtleSpans } from '../sources.ts'
import { Parser } from 'n3'
import { checkApp, KINDS, type CheckFinding, type CheckReport } from './check.ts'

export const USAGE = `semblance check [--config semblance.config.ts] [--json] [--strict]
  What the app's graphs and host code say that Semblance does not hear, or has already: terms that do
  not exist, shapes not met, components restyled or built by hand. Exits 1 on an error (--strict: on
  a warning too).`

/** The guide as someone in `dir` opens it. */
export function guidePath(dir = process.cwd()): string {
  for (const up of ['../../', '../../../']) {
    const path = resolve(import.meta.dirname, up, 'guide/README.md')
    if (existsSync(path)) return relative(dir, path).startsWith('..') ? path : relative(dir, path)
  }
  return 'https://github.com/inferal-oss/semblance/blob/main/docs/USING.md'
}

/** The files the project's page loads: its HTML, then what its scripts import by relative path. */
export function pageSources(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const todo = readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => join(dir, f))
  while (todo.length) {
    const path = todo.shift()!
    const name = relative(dir, path)
    if (name in out || !existsSync(path) || /node_modules/.test(name)) continue
    const text = (out[name] = readFileSync(path, 'utf8'))
    const refs = path.endsWith('.html')
      ? [...text.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"':]+)["']/g)].map((m) => join(dir, m[1]!))
      : [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]|@import\s+(?:url\()?['"](\.{0,2}\/?[^'":]+)['"]/g)].map((m) => resolve(dirname(path), (m[1] ?? m[2])!))
    for (const ref of refs) {
      if (/\?(raw|url)/.test(ref)) continue
      const bare = ref.replace(/\?.*$/, '')
      const hit = [bare, ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].flatMap((e) => [bare + e, join(bare, 'index' + e)]), bare.replace(/\.js$/, '.ts')].find((f) => /\.(tsx?|jsx?|mjs|css|html)$/.test(f) && existsSync(f))
      if (hit) todo.push(hit)
    }
  }
  return out
}

/** Graphs given as a list have no names: each is called by the file of the project it was read from. */
function inFiles(graphs: Record<string, string>, dir: string): Record<string, string> {
  if (!Object.keys(graphs).some((n) => /^\d+$/.test(n))) return graphs
  const files = new Map<string, string>()
  const walk = (d: string, depth: number) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue
      if (e.isDirectory() && depth < 6) walk(join(d, e.name), depth + 1)
      else if (e.name.endsWith('.ttl')) files.set(readFileSync(join(d, e.name), 'utf8'), relative(dir, join(d, e.name)))
    }
  }
  walk(dir, 0)
  return Object.fromEntries(Object.entries(graphs).map(([n, t]) => [files.get(t) ?? `graph ${n}`, t]))
}

/** Check a site: statically, and the shapes its components do not meet when it renders. */
export async function checkSite(config: string, site?: Site): Promise<CheckReport> {
  const dir = dirname(config)
  site ??= await loadSite(config)
  const graphs = inFiles(await namedGraphs(site), dir)
  const report = checkApp({ ontology: ontologySources(), graphs, sources: pageSources(dir), root: site.root })
  if (report.findings.some((f) => f.kind === 'syntax')) return report
  let rendered: Awaited<ReturnType<typeof renderSite>>
  try {
    rendered = await renderSite(site, '/', { styles: false })
  } catch (e) {
    // What was found without rendering still holds.
    report.findings.push({ kind: 'render', severity: 'error', message: `the page did not render, so its shapes were not checked: ${(e as Error).message}` })
    return report
  }
  try {
    const store = rendered.runtime.store
    const f = store.factory
    // The page shows the first screen only; the shapes hold for every component, also another case of a
    // switch, a closed panel or one that is not on the page yet: a projection with no root evaluates them all.
    try {
      rendered.runtime.project({ modality: MOD.Screen, layers: [VAL.ShapesLayer], prefer: site.prefer ?? 'sparql', functions: site.functions, languages: ['en'], name: 'check' }, () => {})
    } catch {
      // What the first screen said is still there.
    }
    // What the app wrote, whatever its Turtle's style; where it is, as far as the spans can tell.
    const written = new Map<string, string>()
    for (const [file, text] of Object.entries(graphs)) for (const q of new Parser().parse(text)) if (!written.has(q.subject.value)) written.set(q.subject.value, file)
    const spans = new Map(Object.entries(graphs).flatMap(([file, text]) => turtleSpans(text).map((s) => [s.subject, { file, line: s.from }] as const)))
    const prefixes = Object.fromEntries(Object.values(graphs).flatMap((t) => [...t.matchAll(/@prefix\s+([\w-]+):\s*<([^>]*)>/g)].map((m) => [m[1]!, m[2]!])))
    const seen = new Set<string>()
    for (const q of store.match(null, f.namedNode(NS.sh + 'resultMessage'), null)) {
      const focus = store.match(q.subject, f.namedNode(NS.sh + 'focusNode'), null)[0]?.object.value
      // Only what the app wrote: not a part a rule of the framework made.
      const where = focus === undefined || !written.has(focus) ? undefined : (spans.get(focus) ?? { file: written.get(focus)! })
      const message = `${focus === undefined ? '' : compactIri(focus, { ...NS, ...prefixes }) + ': '}${q.object.value}`
      if (!where || seen.has(message)) continue
      seen.add(message)
      report.findings.push({ kind: 'shape', severity: 'error', message, ...where })
    }
  } finally {
    rendered.runtime.dispose()
  }
  return report
}

const MOST = 12
/** The report as lines: errors first, each kind at most MOST times. */
export function reportLines(report: CheckReport, most = MOST): string[] {
  const line = (f: CheckFinding) => `  ${f.severity === 'error' ? 'error' : 'warn '}  ${f.file ? `${f.file}${f.line ? ':' + f.line : ''}: ` : ''}${f.message}`
  const out: string[] = []
  const kinds = KINDS.filter((k) => report.findings.some((f) => f.kind === k))
  for (const kind of kinds) {
    const of = report.findings.filter((f) => f.kind === kind)
    out.push(...of.slice(0, most).map(line))
    if (of.length > most) out.push(`         … ${of.length - most} more like it (semblance check --json)`)
  }
  return out
}

/** What the page is made of, in a line. */
export function usedLine(report: CheckReport): string {
  const total = report.used.reduce((n, [, k]) => n + k, 0)
  const shown = report.used.slice(0, 12).map(([c, n]) => (n > 1 ? `${c} ${n}` : c)).join(', ')
  return `${report.used.length} component ${report.used.length === 1 ? 'class' : 'classes'}, ${total} ${total === 1 ? 'instance' : 'instances'}${shown ? `: ${shown}${report.used.length > 12 ? ', …' : ''}` : ''}`
}

export async function run(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { config: { type: 'string', default: 'semblance.config.ts' }, json: { type: 'boolean', default: false }, strict: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false } },
  })
  if (values.help) return console.log(USAGE), 0
  const config = resolve(values.config!)
  if (!existsSync(config)) return console.error(`semblance: no site description at ${config}`), 1
  const report = await checkSite(config)
  const errors = report.findings.filter((f) => f.severity === 'error').length
  if (values.json) console.log(JSON.stringify(report, null, 2))
  else {
    console.log(`semblance check: ${usedLine(report)}`)
    for (const l of reportLines(report)) console.log(l)
    const warnings = report.findings.length - errors
    console.log(report.findings.length ? `${errors} ${errors === 1 ? 'error' : 'errors'}, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}. Every component by what it is for: ${guidePath()}` : 'Nothing to say: every term exists, every shape is met, and no component is restyled or made by hand.')
  }
  return errors || (values.strict && report.findings.length) ? 1 : 0
}

/** After a build: the same, shorter, and never a failure. */
export async function afterBuild(config: string, log: (line: string) => void): Promise<void> {
  try {
    const report = await checkSite(config)
    log(`semblance: ${usedLine(report)}`)
    if (!report.findings.length) return
    for (const l of reportLines(report, 3)) log(l)
    log(`  More: npx semblance check. Every component by what it is for, with examples: ${guidePath()}`)
  } catch (e) {
    log(`semblance: the check could not run: ${(e as Error).message}`)
  }
}
