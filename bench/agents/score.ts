// Scores an app an agent built (bench/agents/README.md): what it uses of Semblance, what it made by
// hand, and what it restyled. Static: it reads the app's files, the graph they load into, and the
// built page when there is one.
//
//   npx tsx bench/agents/score.ts <brief> <app directory> [--json]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Parser, type Quad } from 'n3'
import { ontologySources } from '../../src/node/load.ts'

const C = 'https://semblance.dev/ns/component#'
const CLIP = 'https://semblance.dev/ns/clipboard#'
const STY = 'https://semblance.dev/ns/style#'
const SEM = 'https://semblance.dev/ns/core#'
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
const SUB = 'http://www.w3.org/2000/01/rdf-schema#subClassOf'
const SKIP = new Set(['node_modules', 'dist', '.git', 'data.ttl', '.claude'])
/** What any page is made of: a page of these alone uses none of the library. */
const BASIC = new Set(['Stack', 'Text', 'Button', 'Heading', 'Link', 'Card', 'HostSlot'])

function files(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((f) => {
    if (SKIP.has(f)) return []
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p, root) : [relative(root, p)]
  })
}

const ontology = ontologySources().flatMap((t) => new Parser().parse(t))
const named = new Set(ontology.map((q) => q.subject.value))
const supers = new Map<string, Set<string>>()
for (const q of ontology) if (q.predicate.value === SUB) supers.set(q.subject.value, (supers.get(q.subject.value) ?? new Set()).add(q.object.value))
const rendered = new Set(ontology.filter((q) => q.predicate.value === SEM + 'targets').map((q) => q.object.value))
const ancestors = (c: string, seen = new Set<string>()): Set<string> => {
  if (!seen.has(c)) {
    seen.add(c)
    for (const s of supers.get(c) ?? []) ancestors(s, seen)
  }
  return seen
}
const isComponent = (c: string) => [...ancestors(c)].some((a) => rendered.has(a))
const bySlug = new Map(ontology.filter((q) => q.predicate.value === SEM + 'slug' && q.subject.value.startsWith(C)).map((q) => [q.object.value, q.subject.value]))

export interface Score {
  needs: number
  met: number
  missed: string[]
  /** Distinct framework component classes the app uses, and how much of it is the basic seven. */
  components: string[]
  instances: number
  basicShare: number
  /** Classes of the app's own with a rendering: what it made instead, or besides. */
  own: string[]
  styleRules: number
  raw: number
  /** Rules and CSS that reach into the framework's components. */
  restyles: number
  cssLines: number
  hostLines: number
  /** Terms in Semblance's namespaces that do not exist: said, and silently ignored. */
  invented: string[]
  parses: boolean
  built: boolean
}

export function score(brief: string, dir: string): Score {
  const needs = JSON.parse(readFileSync(new URL('needs.json', import.meta.url), 'utf8'))[brief] as Record<string, string[]>
  const all = files(dir)
  const quads: Quad[] = []
  let parses = true
  for (const f of all.filter((f) => f.endsWith('.ttl')))
    try {
      quads.push(...new Parser().parse(readFileSync(join(dir, f), 'utf8')))
    } catch {
      parses = false
    }
  for (const q of quads) if (q.predicate.value === SUB) supers.set(q.subject.value, (supers.get(q.subject.value) ?? new Set()).add(q.object.value))
  const count = new Map<string, number>()
  const used = (c: string, n = 1) => count.set(c, (count.get(c) ?? 0) + n)
  for (const q of quads) if (q.predicate.value === RDF_TYPE && /semblance\.dev\/ns\/(component|clipboard)#/.test(q.object.value) && named.has(q.object.value)) used(q.object.value)
  // What rules and reactions make, and what the host code makes.
  const source = all.filter((f) => /\.(ts|tsx|js|mjs|html)$/.test(f) && !/config|env\.d/.test(f)).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n')
  const texts = quads.filter((q) => q.object.termType === 'Literal').map((q) => q.object.value).join('\n') + source
  for (const m of texts.matchAll(/\ba\s+c:([A-Z]\w+)/g)) if (named.has(C + m[1])) used(C + m[1])
  for (const m of source.matchAll(/component#([A-Z]\w+)/g)) if (named.has(C + m[1])) used(C + m[1])
  const page = ['dist/index.html'].map((f) => join(dir, f)).find(existsSync)
  const html = page ? readFileSync(page, 'utf8') : ''
  const onPage = new Set([...html.matchAll(/data-sem-c="([^"]+)"/g)].map((m) => bySlug.get(m[1])).filter((c): c is string => !!c))
  const components = new Set([...[...count.keys()].filter(isComponent), ...onPage])
  // An instance of the app's own subclass of a component meets what the component does.
  const typed = quads.filter((q) => q.predicate.value === RDF_TYPE).map((q) => q.object.value)
  const have = new Set([...count.keys(), ...onPage, ...typed].flatMap((c) => [...ancestors(c)]))
  const missed = Object.entries(needs).filter(([, cs]) => !cs.some((c) => have.has(C + c) || have.has(CLIP + c))).map(([n]) => n)
  const short = (c: string) => c.replace(/^.*#/, '')
  const instances = [...count].filter(([c]) => isComponent(c)).reduce((n, [, k]) => n + k, 0)
  const basic = [...count].filter(([c]) => BASIC.has(short(c))).reduce((n, [, k]) => n + k, 0)

  const of = (p: string) => quads.filter((q) => q.predicate.value === p)
  const rules = new Set(quads.filter((q) => q.predicate.value === RDF_TYPE && q.object.value === STY + 'StyleRule').map((q) => q.subject.value))
  const reaches = /data-sem-|\.sem-|(^|[\s>(,])(button|table|t[dhr]|input|select|li|ul|dl|dt|dd|label|nav|header|h[1-6])\b/
  const restyled = new Set(of(STY + 'appliesTo').filter((q) => named.has(q.object.value)).map((q) => q.subject.value))
  for (const p of ['part', 'state']) for (const q of of(STY + p)) {
    const target = of(STY + 'appliesTo').find((a) => a.subject.value === q.subject.value)
    const own = target && !named.has(target.object.value) && [...ancestors(target.object.value)].every((a) => !rendered.has(a))
    if (!own && reaches.test(q.object.value)) restyled.add(q.subject.value)
  }
  const css = all.filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n') + [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
  const lines = (t: string) => t.split('\n').filter((l) => l.trim()).length

  const own = new Set(of(SEM + 'targets').map((q) => q.object.value).filter((c) => !named.has(c)))
  const invented = new Set<string>()
  for (const q of quads) for (const t of [q.predicate, q.object]) if (t.termType === 'NamedNode' && t.value.startsWith('https://semblance.dev/ns/') && !named.has(t.value) && !/rendered|demo/.test(t.value)) invented.add(t.value.replace(/^.*\/ns\//, ''))
  return {
    needs: Object.keys(needs).length,
    met: Object.keys(needs).length - missed.length,
    missed,
    components: [...components].map(short).sort(),
    instances,
    basicShare: instances ? basic / instances : 0,
    own: [...own].map(short).sort(),
    styleRules: rules.size,
    raw: of(STY + 'raw').length,
    restyles: restyled.size + (css.match(/[^{}]*(data-sem-|\.sem-|--sem-)[^{}]*\{/g) ?? []).length,
    cssLines: lines(css),
    hostLines: lines(source),
    invented: [...invented].sort(),
    parses,
    built: !!page,
  }
}

if (import.meta.filename === process.argv[1]) {
  const s = score(process.argv[2], process.argv[3])
  if (process.argv.includes('--json')) console.log(JSON.stringify(s))
  else
    console.log(`${s.met}/${s.needs} needs met by built-in components${s.missed.length ? ` (missed: ${s.missed.join('; ')})` : ''}
${s.components.length} component classes, ${s.instances} instances, ${Math.round(s.basicShare * 100)}% basic: ${s.components.join(' ')}
own components: ${s.own.join(' ') || 'none'}
${s.styleRules} style rules, ${s.raw} raw values, ${s.restyles} restyle the framework; ${s.cssLines} lines of CSS, ${s.hostLines} of host code
invented terms: ${s.invented.join(' ') || 'none'}
parses: ${s.parses}, built: ${s.built}`)
}
