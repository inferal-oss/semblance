// A tick visits the views its change reaches (#607, docs/IVM.md §13): views are filed by what they
// read, and a template's instances (c:Formula's view per component, iv:perReferrer) are routed to the
// foci a change touches. One change costs the same with 10 formula views and with 1,000: a change
// elsewhere, a change to one formula's input, a formula added and one taken away.
import type { Quad } from '@rdfjs/types'
import { describe, expect, it } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { NS } from '../src/ns.ts'
import { Runtime } from '../src/runtime.ts'

const V = 'https://example.org/reach#'

function sheet(formulas: number) {
  const ttl = [
    `@prefix v: <${V}> . @prefix iv: <https://semblance.dev/ns/view#> . @prefix sem: <https://semblance.dev/ns/core#> . @prefix c: <https://semblance.dev/ns/component#> .`,
    `@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> . v:prefixes sh:declare [ sh:prefix "v" ; sh:namespace "${V}"^^xsd:anyURI ] .`,
    // A formula per component: its value, read from the component (c:valueQuery, iv:perReferrer).
    `v:value a iv:View ; iv:perReferrer c:valueQuery ; iv:materialize iv:Graph ; sem:select """SELECT ?value WHERE { $this v:n ?value }""" .`,
    // A view over something else.
    `v:other a iv:View ; sem:select """SELECT (COUNT(?x) AS ?n) WHERE { ?x v:q ?y }""" .`,
  ]
  for (let i = 0; i < formulas; i++) ttl.push(`v:c${i} c:valueQuery v:value ; v:n ${i} .`)
  const store = loadStore('wat', ttl.join('\n'))
  const runtime = new Runtime(store)
  // Every component shown (there is no projection here): its formula is maintained.
  runtime.views.shown = () => true
  runtime.views.start('sparql')
  const calls = { match: 0, select: 0 }
  const { match, select } = store
  store.match = (...a) => (calls.match++, match.apply(store, a))
  store.select = (...a) => (calls.select++, select.apply(store, a))
  const f = store.factory
  const nn = (s: string) => f.namedNode(V + s)
  const int = (n: number) => f.literal(String(n), f.namedNode(NS.xsd + 'integer'))
  const apply = (add: Quad[], remove: Quad[]) => runtime.apply({ add, remove })
  const work = (fn: () => void) => {
    const t = runtime.views.totals
    const before = { steps: t.steps, rowsIn: t.rowsIn, partitions: t.partitions, match: calls.match, select: calls.select }
    fn()
    return { steps: t.steps - before.steps, rowsIn: t.rowsIn - before.rowsIn, partitions: t.partitions - before.partitions, match: calls.match - before.match, select: calls.select - before.select }
  }
  const value = (i: number | string) => (runtime.views.view(runtime.views.instanceOf(V + 'value', `${V}c${i}`))?.rows() ?? []).map((r) => r.get('value')!.value)
  const valueQuery = f.namedNode(NS.c + 'valueQuery')
  // Warm: queries prepared, terms interned.
  for (let i = 0; i < 3; i++) apply([f.quad(nn('w' + i), nn('q'), int(i))], [])
  apply([f.quad(nn('warm'), valueQuery, nn('value')), f.quad(nn('warm'), nn('n'), int(1))], [])
  apply([], [f.quad(nn('warm'), valueQuery, nn('value')), f.quad(nn('warm'), nn('n'), int(1))])
  const result = {
    elsewhere: work(() => apply([f.quad(nn('z'), nn('q'), int(1))], [])),
    input: work(() => apply([f.quad(nn('c3'), nn('n'), int(30))], store.match(nn('c3'), nn('n'), null))),
    added: work(() => apply([f.quad(nn('cNew'), valueQuery, nn('value')), f.quad(nn('cNew'), nn('n'), int(7))], [])),
    removed: work(() => apply([], [f.quad(nn('c5'), valueQuery, nn('value'))])),
    values: { c3: value(3), cNew: value('New'), c5: value(5) },
    views: runtime.views.all().length,
  }
  return result
}

describe('a tick visits the views its change reaches', () => {
  it('one change costs the same with 10 and with 1,000 formula views', () => {
    const small = sheet(10)
    const large = sheet(1000)
    // The formulas are there, and maintained: the changed input, the formula added, the one taken away.
    expect(large.views - small.views).toBe(990)
    for (const r of [small, large]) expect(r.values).toEqual({ c3: ['30'], cNew: ['7'], c5: [] })
    for (const change of ['elsewhere', 'input', 'added', 'removed'] as const) expect(large[change], change).toEqual(small[change])
    // A change elsewhere visits the view that reads it (and the few views every tick visits), not the formulas;
    // a formula's input, that formula alone of them.
    expect(large.elsewhere.steps).toBeLessThan(20)
    expect(large.input.steps).toBe(large.elsewhere.steps)
  }, 120_000)
})
