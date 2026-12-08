// The framework's vocabulary (#611): each term is declared once and typed one way, has one comment
// per language, and a property's rdfs:domain covers every class that uses it (the rest is
// schema:domainIncludes, generated into ontology/domains.ttl by `npm run versions`).
import type { Quad } from '@rdfjs/types'
import { readFileSync } from 'node:fs'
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

/** The overloaded names, each split by a rename in its own change (#611); none may join them. c:series is a class
 *  and a property; c:SplitBlock and c:BlockSelect are each an event class and a reaction. */
const OVERLOADED = new Set(['c:from', 'c:secondary', 'c:line', 'c:goesTo', 'c:series', 'c:SplitBlock', 'c:BlockSelect'])

describe('a term', () => {
  it('is declared in one file', () => {
    const where = new Map<string, Set<string>>()
    for (const [f, qs] of parsed) for (const q of qs) if (q.predicate.value === RDF_TYPE && DECLARING.has(q.object.value) && q.subject.value.startsWith(FRAMEWORK)) {
      const s = where.get(q.subject.value) ?? new Set()
      where.set(q.subject.value, s.add(f))
    }
    const several = [...where].filter(([t, fs]) => fs.size > 1 && !OVERLOADED.has(short(t))).map(([t, fs]) => `${short(t)}: ${[...fs].join(', ')}`)
    expect(several).toEqual([])
  })

  it('is typed one way: an object, a datatype or an rdf:Property', () => {
    const types = new Map<string, Set<string>>()
    for (const q of quads) if (q.predicate.value === RDF_TYPE && PROPERTY_TYPES.includes(q.object.value) && q.subject.value.startsWith(FRAMEWORK)) {
      const s = types.get(q.subject.value) ?? new Set()
      types.set(q.subject.value, s.add(short(q.object.value)))
    }
    const mixed = [...types].filter(([t, ts]) => ts.size > 1 && !OVERLOADED.has(short(t))).map(([t, ts]) => `${short(t)}: ${[...ts].join(', ')}`)
    expect(mixed).toEqual([])
  })

  it('names one thing: a class is not also a property or a reaction', () => {
    const kinds = new Map<string, Set<string>>()
    const kind = (o: string) => PROPERTY_TYPES.includes(o) ? 'property' : o === NS.owl + 'Class' ? 'class' : o === NS.beh + 'Reaction' ? 'reaction' : undefined
    for (const q of quads) if (q.predicate.value === RDF_TYPE && q.subject.value.startsWith(FRAMEWORK)) {
      const k = kind(q.object.value)
      if (k) kinds.set(q.subject.value, (kinds.get(q.subject.value) ?? new Set()).add(k))
    }
    const punned = [...kinds].filter(([t, ks]) => ks.size > 1 && !OVERLOADED.has(short(t))).map(([t, ks]) => `${short(t)}: ${[...ks].join(', ')}`)
    expect(punned).toEqual([])
  })

  it('has one comment per language', () => {
    const comments = new Map<string, number>()
    for (const q of quads) if (q.predicate.value === NS.rdfs + 'comment' && q.subject.termType === 'NamedNode' && q.subject.value.startsWith(FRAMEWORK) && q.object.termType === 'Literal') {
      const k = `${short(q.subject.value)}@${q.object.language}`
      comments.set(k, (comments.get(k) ?? 0) + 1)
    }
    const several = [...comments].filter(([k, n]) => n > 1 && !OVERLOADED.has(k.replace(/@.*$/, ''))).map(([k]) => k)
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
      if (!ds || ENTAILING.has(short(p)) || OVERLOADED.has(short(p))) continue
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
