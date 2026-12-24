// The guide an app's author (a person or an agent) finds in the installed package: guide/README.md
// (docs/USING.md, written by hand), guide/components/<name>.md for every component an app writes (its
// properties and a complete example) and guide/examples/*.ttl (the site's example apps). The package
// build writes it (scripts/build-package.ts); nothing of it is committed. Run it alone to read it:
//
//   npx tsx scripts/gen-guide.ts [outDir]     (default guide/)
//
// The site serves the same files under /llms/guide/, linked first in /llms.txt (scripts/gen-llms.ts).
//
// Why it ships: agents read what is installed, not the site (#706). Why it is generated: what the
// ontology and the gallery say cannot drift from what the guide says. test/guide.test.ts loads every
// example and checks that each component of the guide is there.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Parser, type Quad } from 'n3'
import { NS } from '../src/ns.ts'
import { ontologySources } from '../src/node/load.ts'
import { turtleSpans } from '../src/sources.ts'

const repo = resolve(import.meta.dirname, '..')
const read = (f: string) => readFileSync(join(repo, f), 'utf8')
const SCHEMA = /^https?:\/\/schema\.org\/domainIncludes$/
/** An example longer than this is cut to its component and what it names first. */
const EXAMPLE_LINES = 90

export interface GuideComponent {
  iri: string
  name: string
  file: string
  comment: string
  /** A Turtle document: the component, what it points at, the options it draws from, its reactions. */
  example: string
  /** The instance the example shows. */
  focus: string
  /** Whether the example had to be cut. */
  cut: boolean
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
/** The instance a page shows, where the shortest one would say too little of what the component is for. */
const SHOWN: Record<string, string[]> = {
  // Records one filters, sorts and selects, with the controls of its filters.
  DataGrid: ['dt-grid-logGrid', 'dt-grid-filterText', 'dt-grid-filterLevel'],
}
/** A tag a description names, as text: Markdown would take it for HTML. */
const prose = (s: string) => s.replace(/`[^`]*`|<(?=\/?[a-z])/g, (m) => (m === '<' ? '\\<' : m))
const firstSentence = (s: string) => /^(.+?(?<!\b(?:e\.g|i\.e))[.!?])(\s|$)/.exec(oneLine(s))?.[1] ?? oneLine(s)
export const guideFile = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()

/** The classes the hand-written guide names (`c:Name`), in the order it names them. */
export function guideTerms(text = read('docs/USING.md')): string[] {
  return [...new Set([...text.replace(/```[\s\S]*?```/g, '').matchAll(/`c:([A-Z]\w+)`/g)].map((m) => m[1]!))]
}

const galleryFiles = () => readdirSync(join(repo, 'demo/gallery')).filter((f) => f.endsWith('.ttl')).sort()

export function generateGuide(): { components: GuideComponent[]; files: Map<string, string> } {
  const ontology = ontologySources().flatMap((t) => new Parser().parse(t))
  const texts = Object.fromEntries([...galleryFiles().map((f) => 'demo/gallery/' + f), 'demo/app.ttl'].map((f) => [f, read(f)]))
  const site = Object.entries(texts).flatMap(([path, ttl]) => new Parser().parse(ttl).map((q) => ({ q, path })))

  const index = (quads: Quad[], key: (q: Quad) => string) => {
    const m = new Map<string, Quad[]>()
    for (const q of quads) (m.get(key(q)) ?? m.set(key(q), []).get(key(q))!).push(q)
    return m
  }
  const ont = index(ontology, (q) => q.subject.value)
  const about = index(site.map((s) => s.q), (q) => q.subject.value)
  const values = (m: Map<string, Quad[]>, s: string, p: string) => (m.get(s) ?? []).filter((q) => q.predicate.value === p).map((q) => q.object)
  const comment = (iri: string) => (ont.get(iri) ?? []).find((q) => q.predicate.value === NS.rdfs + 'comment' && (q.object as { language?: string }).language !== 'uk')?.object.value ?? ''
  const supers = (c: string, seen = new Set<string>()): Set<string> => {
    if (!seen.has(c)) {
      seen.add(c)
      for (const o of values(ont, c, NS.rdfs + 'subClassOf')) if (o.termType === 'NamedNode') supers(o.value, seen)
    }
    return seen
  }
  const instancesOf = index(site.map((s) => s.q).filter((q) => q.predicate.value === NS.rdf + 'type'), (q) => q.object.value)

  // --- the statements of the site's Turtle, by subject -----------------------------------------------
  const spans = new Map<string, { text: string; path: string; order: number }[]>()
  const prefixes = new Map<string, string>()
  let order = 0
  for (const [path, ttl] of Object.entries(texts)) {
    const lines = ttl.split('\n')
    for (const m of ttl.matchAll(/@prefix\s+([\w-]*):\s*<([^>]*)>\s*\./g)) prefixes.set(m[1]!, m[2]!)
    for (const s of turtleSpans(ttl)) {
      const text = lines.slice(s.from - 1, s.to).join('\n').trim()
      ;(spans.get(s.subject) ?? spans.set(s.subject, []).get(s.subject)!).push({ text, path, order: order++ })
    }
  }
  const reactionsOf = index(site.map((s) => s.q).filter((q) => q.predicate.value === NS.beh + 'source'), (q) => q.object.value)
  /** The prefixes the site's graphs declare for their queries, and where. */
  const declared = new Map<string, { ns: string; subject: string; paths: string[] }>()
  for (const { q, path } of site) {
    if (q.predicate.value !== NS.sh + 'declare') continue
    const prefix = values(about, q.object.value, NS.sh + 'prefix')[0]?.value
    const ns = values(about, q.object.value, NS.sh + 'namespace')[0]?.value
    if (prefix && ns) (declared.get(prefix) ?? declared.set(prefix, { ns, subject: q.subject.value, paths: [] }).get(prefix)!).paths.push(path)
  }

  /** What an instance needs to be read on its own: what it points at, the options of a property it sets, its reactions. */
  function closure(...focus: string[]): { subjects: string[]; cut: boolean } {
    const seen = new Set<string>()
    const out: string[] = []
    let lines = 0
    let cut = false
    const queue = [...focus]
    while (queue.length) {
      const s = queue.shift()!
      if (seen.has(s) || !spans.has(s)) continue
      seen.add(s)
      const size = spans.get(s)!.reduce((n, x) => n + x.text.split('\n').length, 0)
      if (lines + size > EXAMPLE_LINES && out.length) {
        cut = true
        continue
      }
      lines += size
      out.push(s)
      // Through blank nodes and lists, to every resource the statements name.
      const next: string[] = []
      const walk = (id: string, depth = 0) => {
        for (const q of about.get(id) ?? []) {
          for (const t of [q.predicate, q.object]) if (t.termType === 'NamedNode') next.push(t.value)
          if (q.object.termType === 'BlankNode' && depth < 40) walk(q.object.value, depth + 1)
          // Queries name what they read.
          if (q.object.termType === 'Literal' && /\b(WHERE|CONSTRUCT|SELECT)\b/.test(q.object.value))
            for (const m of q.object.value.matchAll(/\b([\w-]+):([\w-]+)/g)) if (prefixes.has(m[1]!)) next.push(prefixes.get(m[1]!)! + m[2]!)
        }
      }
      walk(s)
      for (const p of next.filter((n) => spans.has(n)))
        for (const range of values(about, p, NS.rdfs + 'range')) next.push(range.value, ...(instancesOf.get(range.value) ?? []).map((q) => q.subject.value))
      next.push(...(reactionsOf.get(s) ?? []).map((q) => q.subject.value))
      // The page around it is not part of it.
      queue.push(...next.filter((n) => !/#(shell|location|state)$/.test(n)))
    }
    return { subjects: out, cut }
  }

  function document(subjects: string[], cut: boolean): string {
    const parts = subjects.flatMap((s) => spans.get(s)!)
    let body = parts.map((p) => p.text).join('\n')
    const paths = new Set(parts.map((p) => p.path))
    // A query with prefixes of the example's own reads them from sh:declare: the example has it too.
    if (/\b(WHERE|CONSTRUCT|SELECT)\b/.test(body)) {
      const named = new Set([...body.matchAll(/(?<![\w:?$/.-])([a-zA-Z][\w-]*):[A-Za-z]/g)].map((m) => m[1]!))
      const wanted = [...declared].filter(([p, d]) => named.has(p) && d.paths.some((x) => paths.has(x) || x === 'demo/app.ttl') && !subjects.includes(d.subject))
      if (wanted.length) body = `ui:prefixes sh:declare ${wanted.map(([p, d]) => `[ sh:prefix "${p}" ; sh:namespace "${d.ns}"^^xsd:anyURI ]`).join(' ,\n    ')} .\n${body}`
    }
    const bare = body.replace(/"""[\s\S]*?"""|"(?:[^"\\]|\\.)*"/g, '')
    const used = [...prefixes].filter(([p]) => new RegExp(`(?<![\\w<#/-])${p}:`).test(bare))
    return `${used.map(([p, ns]) => `@prefix ${p}: <${ns}> .`).join('\n')}\n\n${body}\n${cut ? '# … shortened: the whole of it is in ../examples or on https://semblance.dev/components/\n' : ''}`
  }

  /** What one says of an instance of these classes: the ontology's own words; what rules derive is not one's to say. */
  function properties(classes: string[]): { props: [string, string][]; required: Set<string> } {
    const required = new Set<string>()
    const said = new Map<string, string>()
    for (const [subject, quads] of ont) {
      for (const q of quads) {
        if ((q.predicate.value === NS.rdfs + 'domain' || SCHEMA.test(q.predicate.value)) && classes.includes(q.object.value)) said.set(subject, comment(subject))
        if (q.predicate.value === NS.sh + 'targetClass' && classes.includes(q.object.value))
          for (const p of values(ont, subject, NS.sh + 'property')) {
            const path = values(ont, p.value, NS.sh + 'path')[0]
            if (path?.termType !== 'NamedNode') continue
            if (!said.has(path.value)) said.set(path.value, comment(path.value))
            if (Number(values(ont, p.value, NS.sh + 'minCount')[0]?.value ?? 0) > 0) required.add(path.value)
          }
      }
    }
    const props = [...said].filter(([, what]) => !/^\s*(Derived|Internal)\b/i.test(what))
    return { props: props.sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)) || pname(a).localeCompare(pname(b))), required }
  }
  const pname = (i: string) => {
    const hit = Object.entries(NS).find(([, ns]) => i.startsWith(ns) && !/[#/]/.test(i.slice(ns.length)))
    return hit ? `${hit[0]}:${i.slice(hit[1].length)}` : `<${i}>`
  }
  const propertyLines = (props: [string, string][], required: Set<string>) => props.map(([p, what]) => `- \`${pname(p)}\`${required.has(p) ? ' (required)' : ''}${what ? `: ${prose(firstSentence(what))}` : ''}`).join('\n')

  const components: GuideComponent[] = []
  const files = new Map<string, string>()
  for (const name of guideTerms()) {
    const iri = NS.c + name
    if (!ont.has(iri)) throw new Error(`docs/USING.md names c:${name}, which is not a class of the ontology`)
    // The instance a specimen shows, the shortest whole one first; else one of an example.
    const shown = (instancesOf.get(iri) ?? []).map((q) => q.subject.value).filter((s) => spans.has(s))
    const ranked = shown
      .map((s) => ({ s, ...closure(s), example: spans.get(s)![0]!.path.includes('/_') }))
      .map((x) => ({ ...x, size: x.subjects.reduce((n, s) => n + spans.get(s)!.reduce((k, t) => k + t.text.length, 0), 0), own: spans.get(x.s)!.reduce((k, t) => k + t.text.length, 0) }))
      // Whole, from the gallery, and saying something of itself: not the emptiest instance.
      .sort((a, b) => Number(a.cut) - Number(b.cut) || Number(a.example) - Number(b.example) || Number(a.own < 90) - Number(b.own < 90) || a.size - b.size)
    const chosen = SHOWN[name]?.map((n) => 'https://semblance.dev/demo#' + n)
    const best = chosen ? { s: chosen[0]!, ...closure(...chosen) } : ranked[0]
    const example = best ? document(best.subjects, best.cut) : ''
    const c: GuideComponent = { iri, name, file: `components/${guideFile(name)}.md`, comment: oneLine(comment(iri)), example, focus: best?.s ?? '', cut: best?.cut ?? false }
    components.push(c)

    // --- its page ---------------------------------------------------------------------------------
    const { props, required } = properties([...supers(iri)].filter((s) => s.startsWith('https://semblance.dev/ns/') && s !== NS.sem + 'Component'))
    files.set(
      c.file,
      [
        `# c:${name}`,
        prose(c.comment),
        ...(props.length ? ['## Properties', propertyLines(props, required) + '\n\nAnd those of [every component](_every-component.md).'] : []),
        ...(example ? ['## Example', '```turtle\n' + example.trim() + '\n```'] : []),
      ].join('\n\n') + '\n',
    )
  }
  // Not the app of other libraries' widgets: looking for how to make a page, an agent copied it (#706).
  for (const f of galleryFiles().filter((f) => f.startsWith('_ex-') && f !== '_ex-foreign.ttl')) files.set('examples/' + f.slice(4), texts['demo/gallery/' + f]!)
  const every = properties([NS.sem + 'Component'])
  files.set('components/_every-component.md', `# What every component takes\n\n${propertyLines(every.props, every.required)}\n`)
  files.set(
    'components/README.md',
    [
      '# Components',
      'Every component an app writes, from the ontology: what it is, and its page with properties and an example. By what you need instead: [the guide](../README.md#what-you-need-and-what-it-is).',
      [...components]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => `- [c:${c.name}](${guideFile(c.name)}.md): ${prose(firstSentence(c.comment))}`)
        .join('\n'),
    ].join('\n\n') + '\n',
  )
  // In the tables of needs, each component's name links its page, and each whole app's name its file.
  const pages = new Map(components.map((c) => [c.name, c.file]))
  files.set(
    'README.md',
    read('docs/USING.md').replace(/^\|.*$/gm, (row) => row.replace(/`c:([A-Z]\w+)`/g, (code, name: string) => (pages.has(name) ? `[${code}](${pages.get(name)})` : code)).replace(/`([\w-]+\.ttl)`/g, (code, name: string) => (files.has('examples/' + name) ? `[${code}](examples/${name})` : code))),
  )
  return { components, files }
}

/** Write the guide into `dir`: a new or empty directory, or one that holds an earlier guide, which it replaces. */
export function writeGuide(dir: string): number {
  const { files } = generateGuide()
  if (existsSync(dir) && readdirSync(dir).length && !existsSync(join(dir, 'components/_every-component.md')))
    throw new Error(`${dir} is not empty and holds no guide: give a new or an empty directory`)
  rmSync(dir, { recursive: true, force: true })
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return files.size
}

if (import.meta.filename === process.argv[1]) {
  const dir = resolve(process.argv[2] ?? join(repo, 'guide'))
  console.log(`${writeGuide(dir)} files in ${dir}`)
}
