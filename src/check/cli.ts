// `semblance check` (#706), and what `semblance build` says when it is done: the site's graphs and
// the files its page loads, checked (check.ts), and the shapes' results of rendering it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { MOD, NS, VAL } from '../ns.ts'
import { ontologySources } from '../node/load.ts'
import { loadSite, namedGraphs, renderSite } from '../node/site.ts'
import type { Site } from '../server/site.ts'
import { compactIri } from '../prefixes.ts'
import { turtleSpans } from '../sources.ts'
import { Parser } from 'n3'
import { checkApp, GATE, KINDS, STYLESHEET, type CheckFinding, type CheckReport } from './check.ts'

export const USAGE = `semblance check [--config semblance.config.ts] [--json] [--strict]
  What the app's graphs and host code say that Semblance does not hear, or has already: terms that do
  not exist, shapes not met, HTML of the app's own, styles over the components. Exits 1 on an error
  (--strict: on a warning too). HTML and CSS from host code belong in an ext:Island. A component class of the app's own may
  render HTML when a um:Exception says why; the report lists each.`

/** The guide as someone in `dir` opens it. */
export function guidePath(dir = process.cwd()): string {
  for (const up of ['../../', '../../../']) {
    const path = resolve(import.meta.dirname, up, 'guide/README.md')
    if (existsSync(path)) return relative(dir, path).startsWith('..') ? path : relative(dir, path)
  }
  return 'https://github.com/inferal-oss/semblance/blob/main/docs/USING.md'
}

/** Semblance's own sources, which a checkout's examples import by path. */
const FRAMEWORK = resolve(import.meta.dirname, '..') + sep

/**
 * The files the project's page loads: its HTML, then what its scripts import by path (relative, or from
 * the project's root or `src` as `@/` or `~/`), and what the site's description imports, such as the
 * functions of its rules.
 */
export function pageSources(dir: string, config?: string): Record<string, string> {
  const out: Record<string, string> = {}
  const todo = [...readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => join(dir, f)), ...(config ? [config] : [])]
  while (todo.length) {
    const path = todo.shift()!
    const name = relative(dir, path)
    if (name in out || !existsSync(path) || /node_modules/.test(name) || path.startsWith(FRAMEWORK)) continue
    const text = (out[name] = readFileSync(path, 'utf8'))
    const refs = path.endsWith('.html')
      ? [...text.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"':]+)["']/g)].flatMap((m) => [join(dir, m[1]!), ...(STYLESHEET.test(m[1]!) ? [join(dir, 'public', m[1]!)] : [])])
      : [...text.matchAll(/(?:from|import)\s*\(?\s*['"]((?:\.{1,2}|[@~]?)\/[^'"]+)['"]|@import\s+(?:url\()?['"](\.{0,2}\/?[^'":]+)['"]/g)].flatMap((m) => {
          const rooted = /^[@~]?\/(.*)$/.exec(m[1] ?? '')
          return rooted ? [join(dir, rooted[1]!), join(dir, 'src', rooted[1]!)] : [resolve(dirname(path), (m[1] ?? m[2])!)]
        })
    for (const ref of refs) {
      if (/\?(raw|url)/.test(ref) && !STYLESHEET.test(ref.replace(/\?.*$/, ''))) continue
      const bare = ref.replace(/\?.*$/, '')
      const hit = [bare, ...['.ts', '.tsx', '.js', '.jsx', '.mjs'].flatMap((e) => [bare + e, join(bare, 'index' + e)]), bare.replace(/\.js$/, '.ts')].find((f) => (/\.(tsx?|jsx?|mjs|html)$/.test(f) || STYLESHEET.test(f)) && existsSync(f))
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

/** What an app's files say, without rendering it. */
async function readSite(config: string, site: Site) {
  const dir = dirname(config)
  const graphs = inFiles(await namedGraphs(site), dir)
  return { graphs, report: checkApp({ ontology: ontologySources(), graphs, sources: pageSources(dir, config), root: site.root }) }
}

/** The findings no build passes with (GATE). */
export const refusedBy = (report: CheckReport): CheckFinding[] => report.findings.filter((f) => f.severity === 'error' && GATE.has(f.kind))

/** What fails a build, as lines; none when it passes. For a build, and for a dev server after each edit. */
export async function refusals(config: string): Promise<string[]> {
  const { report } = await readSite(config, await loadSite(config))
  const refused = refusedBy(report)
  return refused.length ? [...reportLines({ ...report, findings: refused }), refusal(refused.length)] : []
}

const refusal = (n: number) => `semblance: the build fails: ${n === 1 ? 'one part of the page is' : `${n} parts of the page are`} HTML or styles of the app's own, not Semblance's. Say it with components, their properties and a theme (${guidePath()}).`

/** Check a site: statically, and the shapes its components do not meet when it renders. */
export async function checkSite(config: string, site?: Site): Promise<CheckReport> {
  site ??= await loadSite(config)
  const { graphs, report } = await readSite(config, site)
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

/** The HTML and looks the app allows itself, each with its reason, for whoever reviews it. */
export const exceptionLines = (report: CheckReport): string[] => report.exceptions.map((x) => `  allowed ${x.allows}: HTML or a look of its own, because ${x.because}`)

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
    for (const l of [...reportLines(report), ...exceptionLines(report)]) console.log(l)
    const warnings = report.findings.length - errors
    console.log(report.findings.length ? `${errors} ${errors === 1 ? 'error' : 'errors'}, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}. Every component by what it is for: ${guidePath()}` : 'Nothing to say: every term exists, every shape is met, and the page is made of components.')
  }
  return errors || (values.strict && report.findings.length) ? 1 : 0
}

/**
 * After a build: the same, shorter. False when the page, or a part of it, is HTML or styles of the app's own that no
 * exception allows (GATE): the build has not passed. Anything else it says does not fail a build, nor does
 * a check that could not run.
 */
export async function afterBuild(config: string, log: (line: string) => void, site?: Site): Promise<boolean> {
  try {
    const report = await checkSite(config, site)
    log(`semblance: ${usedLine(report)}`)
    for (const l of [...reportLines(report, 3), ...exceptionLines(report)]) log(l)
    if (!report.findings.length) return true
    log(`  More: npx semblance check. Every component by what it is for, with examples: ${guidePath()}`)
    const refused = refusedBy(report).length
    if (refused) log(refusal(refused))
    return !refused
  } catch (e) {
    log(`semblance: the check could not run: ${(e as Error).message}`)
    return true
  }
}
