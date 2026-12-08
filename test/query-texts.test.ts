// What a SPARQL rule hands the store (#610): a member-wise rule's members are bound to ?member, so the
// text is one per (rule, focus) however many members change (WAT's prepared-query cache is keyed by
// text); and a rule's text declares only the prefixes it uses.
import { describe, expect, it } from 'vitest'
import { loadRules } from '../src/engine/rules.ts'
import { loadStore, type StoreKind } from '../src/node/load.ts'
import { MOD, NS } from '../src/ns.ts'
import { quadKey } from '../src/rdf.ts'
import { Runtime } from '../src/runtime.ts'
import type { GraphStore } from '../src/store/types.ts'

const X = 'https://example.org/rows#'
const N = 600

const app = `
@prefix x: <${X}> .
@prefix sem: <${NS.sem}> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
x:prefixes sh:declare [ sh:prefix "x" ; sh:namespace "${X}"^^xsd:anyURI ] .
x:Rows a sem:Rule ; sem:targets x:List ; sem:forEach x:item ; sem:stratum 0 ;
    sem:construct """CONSTRUCT { ?row x:of $member ; x:says ?l } WHERE { $member x:label ?l BIND(IRI(CONCAT(STR($this), "/~", ENCODE_FOR_URI(STR($member)))) AS ?row) }""" .
x:list a x:List .
${Array.from({ length: N }, (_, i) => `x:list x:item x:i${i} . x:i${i} x:label "item ${i}" .`).join('\n')}
`

/** The texts of the queries a store is handed (construct and constructFor), by method. */
function recording(store: GraphStore) {
  const texts = { construct: new Set<string>(), constructFor: new Set<string>() }
  const { construct, constructFor } = store
  store.construct = (q, g) => (texts.construct.add(q), construct.call(store, q, g))
  if (constructFor) store.constructFor = (q, v, vals, g) => (texts.constructFor.add(q), constructFor.call(store, q, v, vals, g))
  return texts
}

function rows(kind: StoreKind) {
  const store = loadStore(kind, app)
  const texts = recording(store)
  const runtime = new Runtime(store)
  const screen = runtime.project({ modality: MOD.Screen })
  const f = store.factory
  const relabel = (i: number, l: string) => runtime.apply({ remove: store.match(f.namedNode(X + 'i' + i), f.namedNode(X + 'label'), null), add: [f.quad(f.namedNode(X + 'i' + i), f.namedNode(X + 'label'), f.literal(l))] })
  const out = () => new Set(store.match(null, null, null, screen.engine.graph).filter((q) => q.predicate.value.startsWith(X)).map(quadKey))
  return { store, texts, relabel, out }
}

describe('the texts of rule queries (#610)', () => {
  it('a member-wise rule over 600 members hands the store one text, whatever member changes', () => {
    const wat = rows('wat')
    expect(wat.out().size).toBe(N * 2)
    for (let i = 0; i < N; i += 37) wat.relabel(i, `changed ${i}`)
    const ours = [...wat.texts.construct, ...wat.texts.constructFor].filter((t) => t.includes(X + 'list>'))
    expect(ours).toHaveLength(1)
    expect(ours[0]).not.toContain(X + 'i1>')
    // Without prepared queries (Oxigraph) the members are spliced in: the same output.
    const ox = rows('oxigraph')
    for (let i = 0; i < N; i += 37) ox.relabel(i, `changed ${i}`)
    expect(wat.out()).toEqual(ox.out())
  })

  it('a rule declares only the prefixes it uses', () => {
    const store = loadStore('wat')
    let sparql = 0
    for (const rule of loadRules(store)) {
      if (rule.kind !== 'sparql') continue
      sparql++
      const text = rule.queryParts!.join('$this')
      const header = text.match(/^(?:\s*PREFIX\s+[^\n]*\n)*/i)![0]
      const body = text.slice(header.length)
      for (const [, name] of header.matchAll(/PREFIX\s+([\w-]*):/gi)) expect(body, `${rule.iri} declares ${name}:`).toMatch(new RegExp(`(?<![\\w.-])${name}:`))
      // A handful, not the sixty-odd every query once carried.
      expect(header.split('\n').filter(Boolean).length).toBeLessThan(30)
    }
    expect(sparql).toBeGreaterThan(200)
  })
})
