// What a SPARQL rule hands the store (#610): a member-wise rule's members are bound to ?__member, so the
// text is one per (rule, focus) however many members change (WAT's prepared-query cache is keyed by
// text); and a rule's text declares only the prefixes it uses. The member is bound under a name the
// engine reserves (#642), so a rule's own ?member stays its own.
import { describe, expect, it } from 'vitest'
import type { FnRule } from '../src/engine/context.ts'
import { loadRules, MEMBER_VARIABLE } from '../src/engine/rules.ts'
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

  // Each item says how many items its list has, counted over a variable of the rule's own named
  // ?member in a LATERAL sub-select. Before #642 the binding of $member reached in on the engines
  // that prepare queries (WAT, Rust), and every count was 1. Twins: the same rule with the variable
  // named ?other, and a function rule. A second pair is member-wise over the nodes with two values
  // (sem:watchesManyValued), whose members go to the store several at a time (bulk: VALUES, or a
  // prepared query bound to all of them).
  const counting = (name: string, variable: string) =>
    `x:${name} a sem:Rule ; sem:targets x:List ; sem:forEach x:item ; sem:stratum 0 ;
    sem:construct """CONSTRUCT { ?row x:${name} ?n } WHERE {
      BIND(IRI(CONCAT(STR($this), "/~", ENCODE_FOR_URI(STR($member)))) AS ?row)
      LATERAL { SELECT (COUNT(?${variable}) AS ?n) WHERE { $this x:item ?${variable} } }
    }""" .`
  const tagging = (name: string, variable: string) =>
    `x:${name} a sem:Rule ; sem:targets x:Counter ; sem:watchesManyValued x:marked ; sem:stratum 0 ;
    sem:construct """CONSTRUCT { ?row x:of $member ; x:${name} ?n } WHERE {
      BIND(IRI(CONCAT(STR($this), "/~", ENCODE_FOR_URI(STR($member)))) AS ?row)
      LATERAL { SELECT (COUNT(?${variable}) AS ?n) WHERE { ?${variable} x:tag ?t } }
    }""" .`
  const lists = (n: number) => `
@prefix x: <${X}> .
@prefix sem: <${NS.sem}> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
x:prefixes sh:declare [ sh:prefix "x" ; sh:namespace "${X}"^^xsd:anyURI ] .
${counting('own', 'member')}
${counting('other', 'other')}
x:twin a sem:Rule ; sem:targets x:List ; sem:forEach x:item ; sem:stratum 0 ; sem:function "count-items" .
x:one a x:List ; x:item x:solo .
x:many a x:List .
${Array.from({ length: n }, (_, i) => `x:many x:item x:m${i} .`).join('\n')}
${tagging('tagsOwn', 'member')}
${tagging('tagsOther', 'other')}
x:tag x:marked true .
x:counter a x:Counter .
x:a x:tag "1", "2" . x:b x:tag "1", "2" . x:c x:tag "1", "2" .
`
  const twin: FnRule = (ctx, focus, member) => {
    const f = ctx.f
    const row = f.namedNode(focus.value + '/~' + encodeURIComponent(member!.value))
    return [f.quad(row, f.namedNode(X + 'twin'), f.literal(String(ctx.objects(focus, f.namedNode(X + 'item')).length), f.namedNode('http://www.w3.org/2001/XMLSchema#integer')))]
  }
  const keyed = (prefix: string, members: string[], n: string) => Object.fromEntries(members.map((m) => [prefix + '/~' + encodeURIComponent(X + m), n]))

  // N3 has no SPARQL: the hybrid store runs its queries without prepared ones, as Oxigraph does.
  for (const kind of ['wat', 'rust', 'oxigraph', 'hybrid'] as StoreKind[]) {
    it(`a rule's own ?member is not the member it is evaluated for (${kind}, #642)`, () => {
      const store = loadStore(kind, lists(5))
      const runtime = new Runtime(store)
      const screen = runtime.project({ modality: MOD.Screen, functions: { 'count-items': twin } })
      const f = store.factory
      const counts = (p: string) => Object.fromEntries(store.match(null, f.namedNode(X + p), null, screen.engine.graph).map((q) => [q.subject.value.slice(X.length), q.object.value]))
      const expected = { ...keyed('one', ['solo'], '1'), ...keyed('many', ['m0', 'm1', 'm2', 'm3', 'm4'], '5') }
      for (const p of ['own', 'other', 'twin']) expect(counts(p), p).toEqual(expected)
      // Six tags on three members, whichever way the members reach the store.
      for (const p of ['tagsOwn', 'tagsOther']) expect(counts(p), p).toEqual(keyed('counter', ['a', 'b', 'c'], '6'))
      expect(screen.engine.stats.bulkQueries).toBeGreaterThan(0)
      // A member added and one taken away: the counts follow, the same on all three.
      runtime.apply({ add: [f.quad(f.namedNode(X + 'many'), f.namedNode(X + 'item'), f.namedNode(X + 'm5'))], remove: store.match(f.namedNode(X + 'many'), f.namedNode(X + 'item'), f.namedNode(X + 'm0')) })
      const after = { ...keyed('one', ['solo'], '1'), ...keyed('many', ['m1', 'm2', 'm3', 'm4', 'm5'], '5') }
      for (const p of ['own', 'other', 'twin']) expect(counts(p), p).toEqual(after)
    })
  }

  it(`a rule that writes the reserved ?${MEMBER_VARIABLE} is refused, by name`, () => {
    const app = lists(1).replace('(COUNT(?member) AS ?n) WHERE { $this x:item ?member }', `(COUNT(?${MEMBER_VARIABLE}) AS ?n) WHERE { $this x:item ?${MEMBER_VARIABLE} }`)
    expect(app).toContain(MEMBER_VARIABLE)
    expect(() => new Runtime(loadStore('oxigraph', app)).project({ modality: MOD.Screen, functions: { 'count-items': twin } })).toThrow(new RegExp(`${X}own.*\\?${MEMBER_VARIABLE}`))
  })
})
