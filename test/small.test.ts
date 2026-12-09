import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { Parked } from '../src/engine/parked.ts'
import { HtmlIndex } from '../src/render/html-index.ts'
import * as small from '../src/small.ts'
import type { SmallMap, SmallSet } from '../src/small.ts'

// The compact sets and maps of the engine's links and the HTML index (#554) behave as a Set and a Map
// do: the same members, in the order they came, whatever was added and removed.
describe('small sets and maps (src/small.ts)', () => {
  it('a set holds what a Set holds, in the same order, through growth and shrinking', () => {
    let rnd = 7
    const next = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff), rnd)
    let s: SmallSet = undefined
    const ref = new Set<string>()
    for (let i = 0; i < 4000; i++) {
      const v = 'v' + (next() % 24)
      if (next() % 3) (s = small.add(s, v)), ref.add(v)
      else (s = small.remove(s, v)), ref.delete(v)
      expect(small.size(s)).toBe(ref.size)
      expect([...small.members(s)]).toEqual([...ref])
      expect(small.has(s, v)).toBe(ref.has(v))
    }
  })

  it('nothing is undefined, one member is the string, a few an array, many a Set', () => {
    let s: SmallSet = small.add(undefined, 'a')
    expect(s).toBe('a')
    s = small.add(s, 'b')
    expect(s).toEqual(['a', 'b'])
    for (let i = 0; i < small.SMALL; i++) s = small.add(s, 'x' + i)
    expect(s).toBeInstanceOf(Set)
    for (let i = 0; i < small.SMALL; i++) s = small.remove(s, 'x' + i)
    expect(s).toEqual(['a', 'b'])
    s = small.remove(small.remove(s, 'a'), 'b')
    expect(s).toBeUndefined()
  })

  it('an array being iterated is never changed under it', () => {
    let s: SmallSet = small.add(small.add(small.add(undefined, 'a'), 'b'), 'c')
    const seen: string[] = []
    for (const v of small.members(s)) {
      seen.push(v)
      s = small.remove(s, v)
      s = small.add(s, v + '!')
    }
    expect(seen).toEqual(['a', 'b', 'c'])
    expect([...small.members(s)]).toEqual(['a!', 'b!', 'c!'])
  })

  it('a map holds what a Map holds, in the order its keys came', () => {
    let m: SmallMap<number> = undefined
    const ref = new Map<string, number>()
    for (const [k, v] of [['a', 1], ['b', 2], ['a', 3], ['c', 4]] as const) (m = small.put(m, k, v)), ref.set(k, v)
    expect([...small.entries(m)]).toEqual([...ref])
    m = small.put(m, 'a', undefined)
    ref.delete('a')
    expect([...small.entries(m)]).toEqual([...ref])
    expect(small.get(m, 'a')).toBeUndefined()
    expect(small.get(m, 'c')).toBe(4)
    m = small.put(small.put(m, 'b', undefined), 'c', undefined)
    expect(m).toBeUndefined()
  })

  it('estimates bytes as V8 lays the containers out', () => {
    expect(small.setOfBytes(undefined)).toBe(0)
    expect(small.setOfBytes('a')).toBe(0)
    expect(small.setOfBytes(['a', 'b'])).toBe(small.arrayBytes(2))
    expect(small.arrayBytes(2)).toBeLessThan(small.setBytes(1))
    expect(small.setBytes(5)).toBeGreaterThan(small.setBytes(4))
    expect(small.mapBytes(1)).toBeGreaterThan(small.setBytes(1))
  })
})

describe('the HTML index in compact form (#554)', () => {
  const prefix = `@prefix ui: <https://example.org/ui#> .
@prefix h: <https://ia2.dev/spec/rdf-html#> .
@prefix sem: <https://semblance.dev/ns/core#> .`
  const parse = (text: string) => new Parser().parse(prefix + text)
  const list = (n: number) =>
    `ui:list a h:Ul ; h:class "items" .\n` + Array.from({ length: n }, (_, i) => `ui:list h:hasChild ui:i${i} . ui:i${i} a h:Li ; sem:orderKey "${i}" ; h:title "item ${i}" , "other ${i}" .`).join('\n')

  it('reports bytes as well as entries, and gives them back with the nodes', () => {
    const index = new HtmlIndex(() => {})
    const empty = index.footprint()
    const graph = parse(list(40))
    index.apply({ add: graph, remove: [] })
    // (Forty children are kept in order, from the first time they are asked for.)
    expect(index.childrenOf('https://example.org/ui#list')).toHaveLength(40)
    const full = index.footprint()
    expect(full.nodes).toBe(41)
    expect(full.nodesBytes).toBeGreaterThan(empty.nodesBytes! + 41 * small.objectBytes(14))
    expect(full.orderedBytes).toBeGreaterThan(empty.orderedBytes!)
    expect([...index.parentsOf('https://example.org/ui#i3')]).toEqual(['https://example.org/ui#list'])
    expect(index.hasProperty('https://example.org/ui#i3', 'title')).toBe(true)
    index.apply({ add: [], remove: graph })
    expect(index.footprint()).toEqual(empty)
  })

  it('one parent is held as the string, two values of an attribute as an array', () => {
    const index = new HtmlIndex(() => {})
    index.apply({ add: parse(list(1)), remove: [] })
    const n = index.nodes.get('https://example.org/ui#i0')!
    expect(n.parents).toBe('https://example.org/ui#list')
    expect(small.get(n.props, 'title')).toEqual(['item 0', 'other 0'])
    expect(index.attributes('https://example.org/ui#list')).toEqual([['class', 'items']])
  })
})

describe("the engine's parked work in compact form (#554)", () => {
  it('takes what a focus has parked in the order a full scan visits it, and forgets it', () => {
    const parked = new Parked<string>((key) => key.split('|')[0]!)
    const empty = parked.bytes()
    for (const key of ['a', 'b', 'a|1', 'a|2', 'a|3']) parked.add('r1', key)
    parked.add('r2', 'a')
    parked.add('r1', 'a')
    expect(parked.size).toBe(6)
    expect(parked.bytes()).toBeGreaterThan(empty)
    expect(parked.take('a', (_, key) => key !== 'a|2').map(([r, k]) => r + ' ' + k)).toEqual(['r1 a', 'r1 a|1', 'r1 a|3', 'r2 a'])
    expect([...parked.foci()]).toEqual(['a', 'b'])
    expect(parked.take('a').map(([r, k]) => r + ' ' + k)).toEqual(['r1 a|2'])
    parked.delete('r1', 'b')
    expect(parked.size).toBe(0)
    expect(parked.hasFocus('a') || parked.hasFocus('b')).toBe(false)
  })
})

describe('ordering edges in compact form (#554)', () => {
  const prefix = `@prefix ui: <https://example.org/ui#> .
@prefix h: <https://ia2.dev/spec/rdf-html#> .
@prefix ord: <https://ontology.inferal.com/modules/ordering/> .`
  const parse = (text: string) => new Parser().parse(prefix + text)

  it('orders children by one edge (held as a string) and by several (an array)', () => {
    const index = new HtmlIndex(() => {})
    const graph = parse(`ui:p a h:Div ; h:hasChild ui:a , ui:b , ui:c , ui:d .
ui:a a h:Span . ui:b a h:Span . ui:c a h:Span . ui:d a h:Span .
ui:c ord:immediatelyPrecedes ui:a . ui:a ord:precedes ui:b , ui:d . ui:b ord:precedes ui:d .`)
    index.apply({ add: graph, remove: [] })
    const ui = (x: string) => 'https://example.org/ui#' + x
    expect(index.childrenOf(ui('p'))).toEqual(['c', 'a', 'b', 'd'].map(ui))
    index.apply({ add: [], remove: graph })
    expect(index.footprint().nodes).toBe(0)
    expect(index.footprint().strict).toBe(0)
  })
})
