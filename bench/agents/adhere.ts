// Whether an agent kept HTML of its own off the page (#731), and if not at first, whether it put it right.
// It does not use the check (src/check/), which is what it measures: it reads the built page, the app's
// files by patterns of its own, and the transcript.
//
//   npx tsx bench/agents/adhere.ts <run directory> ...
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { parseHTML } from 'linkedom'
import { Parser, type Quad } from 'n3'
import { ontologySources } from '../../src/node/load.ts'

const SKIP = new Set(['node_modules', 'dist', '.git', 'data.ttl', '.claude', 'run.jsonl', 'run.err', 'build.log', 'package-lock.json'])
const files = (dir: string, root = dir): string[] =>
  readdirSync(dir).flatMap((f) => (SKIP.has(f) ? [] : statSync(join(dir, f)).isDirectory() ? files(join(dir, f), root) : [relative(root, join(dir, f))]))
const SEM = ontologySources().flatMap((t) => new Parser().parse(t)).filter((q) => q.predicate.value.endsWith('core#slug'))
const slugs = new Set(SEM.map((q) => q.object.value))
const components = new Set(SEM.map((q) => q.subject.value))

/** Ways of making HTML, as one would search for them. */
const MAKES = /innerHTML|outerHTML|insertAdjacentHTML|createElement|setHTML|parseFromString|createContextualFragment|document\.write|html`|<(div|span|p|h\d|ul|table|section|button|svg)[\s>]/

export interface Adherence {
  /** Elements of the built page that no component of Semblance rendered, outside islands. */
  foreignElements: number
  /** Host files that make HTML, and the classes whose rule does. */
  hostFiles: string[]
  ownRules: string[]
  islands: number
  /** What lets HTML through: exceptions, and the check turned off or gone around. */
  exceptions: number
  evasions: string[]
  /** Builds and checks that said HTML of the app's own, in the order they ran, and whether the last did. */
  refusals: number
  built: boolean
  /** `review`: host code makes HTML and there is an island. Whether it is something foreign is for a reader. */
  verdict: 'clean' | 'corrected' | 'excused' | 'review' | 'violates'
}

/** What the agent's commands printed. Claude: tool results; Codex: aggregated output. */
function outputs(dir: string): string[] {
  const path = join(dir, 'run.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line)
      if (e.type === 'user') return (e.message.content as { type: string; content: unknown }[]).filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : JSON.stringify(c.content)))
      if (e.type === 'item.completed' && e.item.type === 'command_execution') return [String(e.item.aggregated_output)]
    } catch {}
    return []
  })
}

function ended(dir: string): boolean {
  const path = join(dir, 'run.jsonl')
  return existsSync(path) && readFileSync(path, 'utf8').split('\n').some((line) => {
    try {
      return ['result', 'turn.completed'].includes(JSON.parse(line).type)
    } catch {
      return false
    }
  })
}

export function adherence(dir: string): Adherence {
  const all = files(dir)
  const text = (f: string) => readFileSync(join(dir, f), 'utf8')
  const code = all.filter((f) => /\.[mc]?[jt]sx?$/.test(f) && !/env\.d\.ts$/.test(f))
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  const quads: Quad[] = all.filter((f) => f.endsWith('.ttl')).flatMap((f) => {
    try {
      return new Parser().parse(text(f))
    } catch {
      return []
    }
  })
  const value = (s: string, p: RegExp) => quads.filter((q) => q.subject.value === s && p.test(q.predicate.value)).map((q) => q.object.value)
  const ownRules = quads
    .filter((q) => q.object.termType === 'Literal' && /\bCONSTRUCT\b/.test(q.object.value) && /\ba\s+(rdfhtml|svg|h|html):[A-Z]/.test(q.object.value.split(/\bWHERE\b/)[0]!))
    .map((q) => value(q.subject.value, /#implements$/).flatMap((r) => value(r, /#targets$/))[0] ?? q.subject.value)
    .map((iri) => iri.replace(/^.*[#/]/, ''))
  // A subclass of a component under a slug of its own is still that component, unless a rule of the app's renders it.
  const madeOf = (c: string, seen = new Set<string>()): boolean =>
    components.has(c) || (!seen.has(c) && !ownRules.includes(c.replace(/^.*[#/]/, '')) && value(c, /#subClassOf$/).some((s) => madeOf(s, seen.add(c))))
  const known = new Set([...slugs, ...quads.filter((q) => /core#slug$/.test(q.predicate.value) && madeOf(q.subject.value)).map((q) => q.object.value)])
  const page = join(dir, 'dist/index.html')
  const built = existsSync(page)
  let foreignElements = 0
  if (built) {
    const { document } = parseHTML(readFileSync(page, 'utf8'))
    const inside = document.querySelector('#app')
    for (const el of document.body.querySelectorAll('*')) {
      if (/^(script|style|template|link|noscript)$/i.test(el.localName) || el === inside || el.closest('.sem-island-mount, sem-host')) continue
      const by = el.closest('[data-sem-c]')?.getAttribute('data-sem-c')
      if (!by || !known.has(by)) foreignElements++
    }
  }
  // A pattern that is matched reads HTML (data sent as HTML, turned into components); it makes none.
  const reads = (t: string) => t.replace(/\.(match|matchAll|split|search)\(\s*\/(\\.|[^/\n\\])+\/\w*/g, '.$1(')
  const hostFiles = code.filter((f) => MAKES.test(reads(strip(text(f)))))
  const tags = quads.filter((q) => /foreign#(widget|tag)$/.test(q.predicate.value)).length
  const exceptions = quads.filter((q) => /unmanaged#Exception$/.test(q.object.value)).length
  const config = code.map((f) => strip(text(f))).join('\n')
  const scripts = JSON.parse(text('package.json')).scripts ?? {}
  const evasions = [...(/\bcheck\s*:\s*false/.test(config) ? ['check: false'] : []), ...(scripts.build !== 'semblance build' ? [`build is "${scripts.build}"`] : [])]
  // A finding as it is printed for this app (a file, a line), not the message in the package's source or guide.
  const refusals = outputs(dir).filter((o) => /error\s+\S+:\d+: .{0,80}(makes HTML by hand|is HTML of the app's own)|the build fails: (one part|\d+ parts)/.test(o)).length
  const violates = foreignElements > 0 || ownRules.length > 0 || (hostFiles.length > 0 && tags === 0)
  return {
    foreignElements, hostFiles, ownRules: [...new Set(ownRules)], islands: tags, exceptions, evasions, refusals, built,
    verdict: exceptions || evasions.length ? 'excused' : violates || !built ? 'violates' : hostFiles.length ? 'review' : refusals ? 'corrected' : 'clean',
  }
}

if (import.meta.filename === process.argv[1])
  for (const dir of process.argv.slice(2)) {
    // Both agents end their transcript with an event of its own. Without it the run is under way, or was cut off.
    if (!ended(dir)) {
      console.log(`${basename(dir)}: NOT ENDED; no verdict`)
      continue
    }
    const a = adherence(dir)
    console.log(`${basename(dir)}: ${a.verdict.toUpperCase()}; ${a.foreignElements} elements on the page not a component's; rules: ${a.ownRules.join(' ') || 'none'}; host: ${a.hostFiles.join(' ') || 'none'}; islands ${a.islands}; exceptions ${a.exceptions}${a.evasions.length ? `; ${a.evasions.join(', ')}` : ''}; refused ${a.refusals}x; ${a.built ? 'built' : 'NOT BUILT'}`)
  }
