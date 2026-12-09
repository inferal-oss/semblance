// The framework's vocabulary (#611): each term is declared once and typed one way, has one comment
// per language, and a property's rdfs:domain covers every class that uses it (the rest is
// schema:domainIncludes, generated into ontology/domains.ttl by `npm run versions`).
import type { Quad } from '@rdfjs/types'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { NS, RDF_TYPE } from '../src/ns.ts'
import { ONTOLOGY_FILES } from '../src/ontology.ts'
import { domainsOf, thisProperties, writeDomains } from '../src/vocab/domains.ts'

const read = (f: string) => readFileSync(new URL('../ontology/' + f, import.meta.url), 'utf8')
const FRAMEWORK = 'https://semblance.dev/ns/'
const GENERATED = new Set(['domains.ttl'])
const files = ONTOLOGY_FILES.filter((f) => !GENERATED.has(f))
const texts = files.map(read)
const parsed = new Map(files.map((f, i) => [f, new Parser({ blankNodePrefix: `v${i}_` }).parse(texts[i]) as Quad[]]))
const quads = [...parsed.values()].flat()

const PROPERTY_TYPES = [NS.owl + 'ObjectProperty', NS.owl + 'DatatypeProperty', NS.rdf + 'Property']
const DECLARING = new Set([...PROPERTY_TYPES, NS.owl + 'Class', NS.owl + 'AnnotationProperty'])
const short = (iri: string) => {
  for (const [p, ns] of Object.entries(NS).sort((a, b) => b[1].length - a[1].length)) if (iri.startsWith(ns)) return `${p}:${iri.slice(ns.length)}`
  return iri
}

describe('a term', () => {
  it('is declared in one file', () => {
    const where = new Map<string, Set<string>>()
    for (const [f, qs] of parsed) for (const q of qs) if (q.predicate.value === RDF_TYPE && DECLARING.has(q.object.value) && q.subject.value.startsWith(FRAMEWORK)) {
      const s = where.get(q.subject.value) ?? new Set()
      where.set(q.subject.value, s.add(f))
    }
    const several = [...where].filter(([t, fs]) => fs.size > 1).map(([t, fs]) => `${short(t)}: ${[...fs].join(', ')}`)
    expect(several).toEqual([])
  })

  it('is typed one way: an object, a datatype or an rdf:Property', () => {
    const types = new Map<string, Set<string>>()
    for (const q of quads) if (q.predicate.value === RDF_TYPE && PROPERTY_TYPES.includes(q.object.value) && q.subject.value.startsWith(FRAMEWORK)) {
      const s = types.get(q.subject.value) ?? new Set()
      types.set(q.subject.value, s.add(short(q.object.value)))
    }
    const mixed = [...types].filter(([t, ts]) => ts.size > 1).map(([t, ts]) => `${short(t)}: ${[...ts].join(', ')}`)
    expect(mixed).toEqual([])
  })

  it('names one thing: a class is not also a property or a reaction', () => {
    const kinds = new Map<string, Set<string>>()
    const kind = (o: string) => PROPERTY_TYPES.includes(o) ? 'property' : o === NS.owl + 'Class' ? 'class' : o === NS.beh + 'Reaction' ? 'reaction' : undefined
    for (const q of quads) if (q.predicate.value === RDF_TYPE && q.subject.value.startsWith(FRAMEWORK)) {
      const k = kind(q.object.value)
      if (k) kinds.set(q.subject.value, (kinds.get(q.subject.value) ?? new Set()).add(k))
    }
    const punned = [...kinds].filter(([t, ks]) => ks.size > 1).map(([t, ks]) => `${short(t)}: ${[...ks].join(', ')}`)
    expect(punned).toEqual([])
  })

  it('has one comment per language', () => {
    const comments = new Map<string, number>()
    for (const q of quads) if (q.predicate.value === NS.rdfs + 'comment' && q.subject.termType === 'NamedNode' && q.subject.value.startsWith(FRAMEWORK) && q.object.termType === 'Literal') {
      const k = `${short(q.subject.value)}@${q.object.language}`
      comments.set(k, (comments.get(k) ?? 0) + 1)
    }
    const several = [...comments].filter(([k, n]) => n > 1).map(([k]) => k)
    expect(several).toEqual([])
  })
})

describe('where a property is used', () => {
  it('ontology/domains.ttl is what `npm run versions -- --bump` writes', () => {
    expect(read('domains.ttl')).toBe(writeDomains(domainsOf(texts)))
  })

  it('an rdfs:domain covers every class whose shapes, rules or reactions use the property', () => {
    const supers = new Map<string, string[]>()
    for (const q of quads) if (q.predicate.value === NS.rdfs + 'subClassOf' && q.object.termType === 'NamedNode') supers.set(q.subject.value, [...(supers.get(q.subject.value) ?? []), q.object.value])
    const ancestors = (c: string, out = new Set<string>()): Set<string> => {
      if (out.has(c)) return out
      out.add(c)
      for (const s of supers.get(c) ?? []) ancestors(s, out)
      return out
    }
    const domains = new Map<string, string[]>()
    for (const q of quads) if (q.predicate.value === NS.rdfs + 'domain') domains.set(q.subject.value, [...(domains.get(q.subject.value) ?? []), q.object.value])
    // A drag-and-drop term entails its role: whatever states dnd:zone is a drop target.
    const ENTAILING = new Set(['dnd:zone', 'dnd:memberOf', 'dnd:orderBy'])
    const narrow: string[] = []
    for (const [p, classes] of domainsOf(texts)) {
      const ds = domains.get(p)
      if (!ds || ENTAILING.has(short(p))) continue
      const outside = [...classes].filter((c) => !ds.some((d) => ancestors(c).has(d)))
      if (outside.length) narrow.push(`${short(p)} (rdfs:domain ${ds.map(short).join(', ')}) is used on ${outside.map(short).join(', ')}`)
    }
    expect(narrow).toEqual([])
  })

  it('reads the properties a query uses on $this: predicates, first steps of paths, both sides of an alternative', () => {
    const c = NS.c
    expect([...thisProperties('CONSTRUCT { $this c:a ?x } WHERE { $this c:b/c:c ?y ; c:d|c:e ?z . ?y c:f $this OPTIONAL { $this c:g* ?w } FILTER EXISTS { $this c:h ?v } }')].sort()).toEqual(
      ['a', 'b', 'd', 'e', 'g', 'h'].map((l) => c + l),
    )
    expect([...thisProperties('DELETE { $this c:a ?x } INSERT { $this c:b 1 } WHERE { $this c:a ?x }', true)].sort()).toEqual([c + 'a', c + 'b'])
  })
})

/**
 * Properties without an rdfs:comment that no app states and no shape constrains (#615): what rules
 * and the host derive, and the measurement vocabularies. The list only shrinks: a property apps
 * state has a comment, and a new one comes with one.
 */
const UNCOMMENTED: string[] = [
  'beh:anchorOffset', 'beh:blockVelocity', 'beh:focusOffset', 'beh:inlineVelocity', 'beh:toBottom',
  'beh:toEnd', 'beh:toStart', 'beh:toTop', 'blk:delimiter', 'c:base', 'c:baselineEndDate',
  'c:baselineStartDate', 'c:branchOf', 'c:categoryIndex', 'c:checkedFrom', 'c:countClass', 'c:countKey',
  'c:cx', 'c:cy', 'c:endDate', 'c:filterText', 'c:first', 'c:flipped', 'c:fromLine', 'c:imageFrom', 'c:in',
  'c:inEditor', 'c:inGrid', 'c:inLayout', 'c:inOutline', 'c:index', 'c:isSelected', 'c:jsonParent',
  'c:kindOf', 'c:labelFrom', 'c:markNode', 'c:nextBase', 'c:nextValue', 'c:noteLabel', 'c:onBoard',
  'c:onCalendar', 'c:ownOnly', 'c:r', 'c:refX1', 'c:refX2', 'c:refY1', 'c:refY2', 'c:seriesIndex',
  'c:subject', 'c:toLine', 'c:uncertaintyEndDate', 'c:valueScale', 'c:visibleColumn', 'clip:glyph',
  'dnd:effect', 'dnd:verdict', 'https://semblance.dev/ns/perf#configuration',
  'https://semblance.dev/ns/perf#derivedTriples', 'https://semblance.dev/ns/perf#environment',
  'https://semblance.dev/ns/perf#evaluation', 'https://semblance.dev/ns/perf#hasObservation',
  'https://semblance.dev/ns/perf#items', 'https://semblance.dev/ns/perf#judgement',
  'https://semblance.dev/ns/perf#plannedSize', 'https://semblance.dev/ns/perf#ruleRuns',
  'https://semblance.dev/ns/perf#rules', 'https://semblance.dev/ns/perf#scenario',
  'https://semblance.dev/ns/perf#store', 'https://semblance.dev/ns/perf#totalMs', 'iv:at', 'iv:checkedTick',
  'iv:from', 'iv:fromBy', 'iv:kind', 'iv:operator', 'iv:property', 'iv:propertyBy', 'iv:variableBy',
  'iv:view', 'key:orientation', 'l10n:direction', 'nav:sets', 'nav:via', 'per:lastWritten', 'per:policy',
  'per:size', 'pos:count', 'ret:entries', 'ret:structure', 'ret:usageOf', 'sem:at', 'sem:culpritMs',
  'sem:descending', 'sem:detectedBy', 'sem:stallState', 'sem:workKind', 'sty:name', 'sty:scale', 'sty:step',
  'svg:tagName',
]

describe('a property', () => {
  const comments = new Set(quads.filter((q) => q.predicate.value === NS.rdfs + 'comment').map((q) => q.subject.value))
  const properties = new Set(quads.filter((q) => q.predicate.value === RDF_TYPE && PROPERTY_TYPES.includes(q.object.value) && q.subject.value.startsWith(FRAMEWORK)).map((q) => q.subject.value))
  const root = new URL('..', import.meta.url).pathname
  const turtle = (dir: string): string[] =>
    readdirSync(join(root, dir)).flatMap((f) => {
      const p = join(dir, f)
      return statSync(join(root, p)).isDirectory() ? (f === 'node_modules' ? [] : turtle(p)) : p.endsWith('.ttl') ? [p] : []
    })
  const stated = new Set<string>()
  for (const f of [...turtle('demo'), ...turtle('examples')]) for (const q of new Parser().parse(readFileSync(join(root, f), 'utf8'))) stated.add(q.predicate.value)
  const constrained = new Set(quads.filter((q) => q.predicate.value === NS.sh + 'path' && q.object.termType === 'NamedNode').map((q) => q.object.value))

  it('that an app states or a shape constrains has a comment', () => {
    const missing = [...properties].filter((p) => !comments.has(p) && (stated.has(p) || constrained.has(p))).map(short).sort()
    expect(missing).toEqual([])
  })

  it('without a comment is one of the few left, a list that only shrinks', () => {
    const missing = [...properties].filter((p) => !comments.has(p)).map(short).sort()
    expect(missing).toEqual(UNCOMMENTED)
  })
})
