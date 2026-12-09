import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { HtmlIndex } from '../src/render/html-index.ts'
import { compareCodePoints, compareKeys, tupleKey } from '../src/render/order-key.ts'

/** A small deterministic generator (mulberry32), so a failure names its seed. */
function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Keys of every kind, overlapping on purpose: numbers, number-like text, text, tuples of both. */
function keys(rnd: () => number, count: number): string[] {
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
  const atom = (): number | string =>
    pick([
      () => pick([0, 1, 2, 10, -1, 1.5, 1e3, -0]),
      () => pick(['1', '2', '10', '1a', 'a', 'b', 'B', '', ' ', '-', '01', '1.0', '1e3', 'NaN', 'Infinity', '￿', '\u{1f600}', 'ä']),
    ])()
  const one = (): string => {
    const kind = rnd()
    if (kind < 0.4) return String(atom())
    const parts = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => (rnd() < 0.25 ? { desc: atom() } : atom()))
    return tupleKey(parts)
  }
  return Array.from({ length: count }, one)
}

const sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0)

describe('order keys (#603)', () => {
  it('compares mixed numbers and text in one total order', () => {
    // The cycle the plain string fallback had: '2' < '10', '10' < '1a', '1a' < '2'.
    expect(compareKeys('2', '10')).toBeLessThan(0)
    expect(compareKeys('10', '1a')).toBeLessThan(0)
    expect(compareKeys('2', '1a')).toBeLessThan(0)
    // The same in tuple components.
    const t = (v: number | string) => tupleKey([v])
    expect(compareKeys(t(2), t(10))).toBeLessThan(0)
    expect(compareKeys(t(10), t('1a'))).toBeLessThan(0)
    expect(compareKeys(t(2), t('1a'))).toBeLessThan(0)
    // A plain key is the tuple of its one component.
    expect(compareKeys('3', tupleKey([2, 'x']))).toBeGreaterThan(0)
    expect(compareKeys('a', tupleKey([5]))).toBeGreaterThan(0)
    // Descending reverses the component; equal values are ordered by their text.
    expect(compareKeys(tupleKey([{ desc: 1 }]), tupleKey([{ desc: 2 }]))).toBeGreaterThan(0)
    expect(sign(compareKeys('1', '1.0'))).toBe(-sign(compareKeys('1.0', '1')))
    expect(compareKeys('1', '1.0')).not.toBe(0)
  })

  it('compares text by code point', () => {
    expect(compareCodePoints('￿', '\u{1f600}')).toBeLessThan(0)
    expect(compareCodePoints('\u{1f600}', '￿')).toBeGreaterThan(0)
    expect(compareKeys('￿', '\u{1f600}')).toBeLessThan(0)
    expect(compareCodePoints('a', 'ab')).toBeLessThan(0)
  })

  it('is antisymmetric and transitive, and equal only for the same key', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const ks = keys(random(seed), 60)
      for (const a of ks)
        for (const b of ks) {
          const ab = sign(compareKeys(a, b))
          expect(ab, `seed ${seed}: ${JSON.stringify([a, b])}`).toBe(-sign(compareKeys(b, a)) || 0)
          expect(ab === 0, `seed ${seed}: ${JSON.stringify([a, b])}`).toBe(a === b)
        }
      for (const a of ks)
        for (const b of ks) {
          if (compareKeys(a, b) > 0) continue
          for (const c of ks) if (compareKeys(b, c) <= 0) expect(compareKeys(a, c), `seed ${seed}: ${JSON.stringify([a, b, c])}`).toBeLessThanOrEqual(0)
        }
    }
  })

  it('sorts the same siblings the same from any insertion order', () => {
    const prefix = `@prefix ui: <https://example.org/ui#> .
@prefix h: <https://ia2.dev/spec/rdf-html#> .
@prefix sem: <https://semblance.dev/ns/core#> .
`
    const lit = (k: string) => JSON.stringify(k)
    for (let seed = 1; seed <= 10; seed++) {
      const rnd = random(seed)
      const ks = keys(rnd, 40)
      const triples = ks.map((k, i) => `ui:root h:hasChild ui:c${i} . ui:c${i} a h:Li ; sem:orderKey ${lit(k)} .`)
      let first: string[] | undefined
      for (let round = 0; round < 5; round++) {
        const shuffled = [...triples]
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1))
          ;[shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]
        }
        const index = new HtmlIndex()
        index.apply({ add: new Parser().parse(prefix + `ui:root a h:Ul .`), remove: [] })
        // One at a time, as an incremental store adds them.
        for (const t of shuffled) index.apply({ add: new Parser().parse(prefix + t), remove: [] })
        const order = index.childrenOf('https://example.org/ui#root')
        if (first) expect(order, `seed ${seed}, round ${round}`).toEqual(first)
        else first = order
      }
    }
  })
})
