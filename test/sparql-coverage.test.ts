import { describe, expect, it } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { SPARQL_PREFIXES } from '../src/ns.ts'

// SPARQL is the primary implementation: every rendering has a SPARQL rule for every modality
// it renders in, and a function twin (the oracle and the faster path). The only way out is a
// SPARQL extension the engines do not have yet (sem:needsExtension), or tracked work
// (sem:awaitsWork, an issue), with a sem:functionOnly reason saying what it awaits.
const store = loadStore('oxigraph')
const rows = (query: string) =>
  store.select(SPARQL_PREFIXES + query, [store.factory.defaultGraph()]).map((r) => Object.fromEntries([...r].map(([k, v]) => [k, v.value.replace(/^.*[#/]/, '')])))

describe('SPARQL coverage', () => {
  it('every rendering has SPARQL for every modality it renders in, and a function twin', () => {
    // A rule covers its sem:modality, or every modality when it names none (a function rule as a
    // SPARQL rule); a rendering that names its sem:modality renders in that one only.
    const gaps = rows(`SELECT DISTINCT ?rendering ?missing WHERE {
  ?rendering a sem:Rendering .
  FILTER NOT EXISTS { ?rendering sem:needsExtension ?extension }
  FILTER NOT EXISTS { ?rendering sem:awaitsWork ?issue }
  VALUES ?modality { mod:Screen mod:Text }
  FILTER(NOT EXISTS { ?rendering sem:modality ?own } || EXISTS { ?rendering sem:modality ?modality })
  BIND(EXISTS { ?fn sem:implements ?rendering ; sem:function ?name FILTER(NOT EXISTS { ?fn sem:modality ?fm } || EXISTS { ?fn sem:modality ?modality }) } AS ?functionCovers)
  BIND(EXISTS { ?q sem:implements ?rendering ; sem:construct|sem:constructFrom/sem:construct ?text FILTER(NOT EXISTS { ?q sem:modality ?qm } || EXISTS { ?q sem:modality ?modality }) } AS ?sparqlCovers)
  BIND(NOT EXISTS { ?rule sem:implements ?rendering } AS ?none)
  FILTER(?functionCovers != ?sparqlCovers || ?none)
  BIND(IF(?none, "a rule", CONCAT(IF(?functionCovers, "SPARQL", "function"), " for ", STRAFTER(STR(?modality), "#"))) AS ?missing)
} ORDER BY ?rendering`)
    expect(gaps).toEqual([])
  })

  it('sem:functionOnly only says which extension or tracked work a rendering awaits', () => {
    const loose = rows(`SELECT ?rendering ?why WHERE {
  ?rendering sem:functionOnly ?why .
  FILTER(!(EXISTS { ?rendering sem:needsExtension ?extension } && STRSTARTS(?why, "awaits sx:"))
    && !(EXISTS { ?rendering sem:awaitsWork ?issue } && STRSTARTS(?why, "awaits #")))
} ORDER BY ?rendering`)
    expect(loose).toEqual([])
  })

  it('what awaits tracked work (sem:awaitsWork) is this list, which only shrinks', () => {
    const awaiting = rows(`SELECT ?rendering ?issue WHERE { ?rendering sem:awaitsWork ?issue } ORDER BY ?issue ?rendering`)
    expect(awaiting).toEqual([
      // The typeahead's and tag input's function twins (#493).
      ...['TagInputPills', 'TypeaheadMatches', 'TypeaheadOptions', 'TypeaheadRendering'].map((rendering) => ({ rendering, issue: '493' })),
    ])
  })

  it('a SPARQL rule that needs an extension has a function twin, for stores without it', () => {
    const loose = rows(`SELECT ?rule WHERE {
  ?rule sem:needsExtension ?extension ; sem:construct ?text ; sem:implements ?rendering .
  FILTER NOT EXISTS { ?fn sem:implements ?rendering ; sem:function ?name }
} ORDER BY ?rule`)
    expect(loose).toEqual([])
    const reactions = rows(`SELECT ?reaction WHERE {
  ?reaction a beh:Reaction ; sem:needsExtension ?extension .
  FILTER(EXISTS { ?reaction beh:inserts ?i } || EXISTS { ?reaction beh:deletes ?d })
  FILTER NOT EXISTS { ?reaction sem:function ?name }
} ORDER BY ?reaction`)
    expect(reactions).toEqual([])
  })

  it('every reaction has SPARQL (beh:deletes / beh:inserts)', () => {
    const loose = rows(`SELECT ?reaction WHERE {
  ?reaction a beh:Reaction .
  FILTER NOT EXISTS { ?reaction beh:inserts ?i } FILTER NOT EXISTS { ?reaction beh:deletes ?d }
} ORDER BY ?reaction`)
    expect(loose).toEqual([])
  })
})
