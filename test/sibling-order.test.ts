import type { Quad } from '@rdfjs/types'
import { parseHTML } from 'linkedom'
import { Parser } from 'n3'
import { afterEach, describe, expect, it } from 'vitest'
import { DomRenderer } from '../src/render/dom.ts'
import { HtmlIndex } from '../src/render/html-index.ts'
import { tupleKey } from '../src/render/order-key.ts'
import { toHTML } from '../src/render/serialize.ts'

// Siblings placed by order key (#606): a large parent keeps its children in order as they come, go
// and change keys, and the patcher places only what moved. One change under 5,000 children costs
// what it costs under 100.

const UI = 'https://example.org/ui#'
const prefix = `@prefix ui: <${UI}> .
@prefix h: <https://ia2.dev/spec/rdf-html#> .
@prefix sem: <https://semblance.dev/ns/core#> .
@prefix ord: <https://ontology.inferal.com/modules/ordering/> .
`
const parse = (text: string): Quad[] => new Parser().parse(prefix + text)
const lit = (k: string) => JSON.stringify(k)

const keepOrderFrom = HtmlIndex.keepOrderFrom
afterEach(() => void (HtmlIndex.keepOrderFrom = keepOrderFrom))

function item(i: number, key: string) {
  return `ui:list h:hasChild ui:i${i} . ui:i${i} a h:Li ; sem:orderKey ${lit(key)} ; h:hasChild ui:t${i} . ui:t${i} a h:Text ; h:data "item ${i}" .`
}

function mount(graph: string) {
  const { document } = parseHTML('<!doctype html><html><body><main></main></body></html>')
  const host = document.querySelector('main')!
  const errors: string[] = []
  const index = new HtmlIndex((e) => errors.push(e.message))
  const renderer = new DomRenderer(index, host, UI + 'workspace')
  const quads = parse(`ui:root a h:Section ; sem:renders ui:workspace ; h:hasChild ui:list . ui:list a h:Ul ; sem:orderKey "0" .\n` + graph)
  index.apply({ add: quads, remove: [] })
  renderer.flush()
  const graphNow = new Set(quads.map(key))
  return {
    host, index, renderer, errors,
    change(remove: string, add: string) {
      const r = parse(remove), a = parse(add)
      for (const q of r) graphNow.delete(key(q))
      for (const q of a) graphNow.add(key(q))
      const before = { comparisons: index.comparisons, visits: renderer.visits, ops: renderer.ops }
      index.apply({ remove: r, add: a })
      renderer.flush()
      return { comparisons: index.comparisons - before.comparisons, visits: renderer.visits - before.visits, ops: renderer.ops - before.ops }
    },
    /** The DOM is what a fresh index of the same graph serializes, and what this one does. */
    check() {
      const fresh = new HtmlIndex()
      fresh.apply({ add: [...graphNow].map((t) => parse(t)[0]!), remove: [] })
      const html = toHTML(fresh, UI + 'workspace')
      expect(toHTML(index, UI + 'workspace')).toBe(html)
      expect(host.innerHTML).toBe(html)
    },
  }
}
const term = (t: Quad['object']) => (t.termType === 'Literal' ? `${lit(t.value)}` : `<${t.value}>`)
const key = (q: Quad) => `<${q.subject.value}> <${q.predicate.value}> ${term(q.object)} .`

describe('siblings kept in order (#606)', () => {
  it('one key change, one child added and one removed cost the same under 100 and 5,000 children', () => {
    const costs = [100, 5000].map((n) => {
      const m = mount(Array.from({ length: n }, (_, i) => item(i, tupleKey([i]))).join('\n'))
      const mid = n >> 1
      // One item's key changes: it moves to the front.
      const moved = m.change(`ui:i${mid} sem:orderKey ${lit(tupleKey([mid]))} .`, `ui:i${mid} sem:orderKey ${lit(tupleKey([-1]))} .`)
      const added = m.change('', item(n, tupleKey([mid + 0.5])))
      const removed = m.change(item(3, tupleKey([3])), '')
      m.check()
      expect(m.errors).toEqual([])
      return { n, moved, added, removed }
    })
    const [small, large] = costs
    for (const what of ['moved', 'added', 'removed'] as const) {
      // The same DOM operations and children looked at; comparisons grow with the binary search only.
      expect(large![what].ops, what).toBe(small![what].ops)
      expect(large![what].visits, what).toBe(small![what].visits)
      expect(large![what].comparisons, what).toBeLessThanOrEqual(small![what].comparisons + 4 * (Math.log2(5000) - Math.log2(100)) + 4)
      expect(large![what].comparisons, what).toBeLessThan(60)
    }
  })

  it('draws what a fresh index draws, through keys, precedence, resolution and recreation', () => {
    for (const from of [0, 32]) {
      HtmlIndex.keepOrderFrom = from
      const n = 40
      const m = mount(Array.from({ length: n }, (_, i) => item(i, i % 3 ? tupleKey([i]) : String(i))).join('\n'))
      m.check()
      // Keys change, siblings swap places.
      m.change(`ui:i5 sem:orderKey ${lit(tupleKey([5]))} .`, `ui:i5 sem:orderKey ${lit(tupleKey([30.5]))} .`), m.check()
      m.change(`ui:i7 sem:orderKey ${lit(tupleKey([7]))} . ui:i8 sem:orderKey ${lit(tupleKey([8]))} .`, `ui:i7 sem:orderKey ${lit(tupleKey([8]))} . ui:i8 sem:orderKey ${lit(tupleKey([7]))} .`), m.check()
      // A child loses its key for a moment, and gets another.
      m.change(`ui:i10 sem:orderKey ${lit(tupleKey([10]))} .`, '')
      // Siblings with no precedence, one without a key: an ambiguous order, reported.
      expect(m.errors.splice(0).join()).toContain('ambiguous order')
      m.change('', `ui:i10 sem:orderKey "zz" .`), m.check()
      // A child with a precedence as well: not kept in order while it has it.
      m.change('', `ui:i11 ord:immediatelyPrecedes ui:i2 .`), m.check()
      m.change(`ui:i11 ord:immediatelyPrecedes ui:i2 .`, ''), m.check()
      // A child that is a component's focus, drawn as the root it renders, then as another.
      m.change('', `ui:list h:hasChild ui:c . ui:c sem:orderKey "1.5" . ui:r1 a h:P ; sem:renders ui:c .`), m.check()
      m.change(`ui:r1 a h:P ; sem:renders ui:c .`, `ui:r2 a h:Em ; sem:renders ui:c .`), m.check()
      // A child's element made anew (its class changes).
      m.change(`ui:i12 a h:Li .`, `ui:i12 a h:Div .`), m.check()
      // A child moves to another parent.
      m.change(`ui:list h:hasChild ui:i13 .`, `ui:root h:hasChild ui:i13 .`), m.check()
      expect(m.host.querySelectorAll('ul > li').length).toBeGreaterThan(30)
      expect(m.errors).toEqual([])
    }
  })
})
