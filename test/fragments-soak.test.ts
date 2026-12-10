// Owned data larger than the budget (docs/RETENTION.md §9.6): a fragmented collection that grows to many
// times ret:keepOwned keeps about keepOwned of it in memory, each batch costs about the same as the
// first, and a reload from storage has every member.
import type { Quad } from '@rdfjs/types'
import { describe, expect, it } from 'vitest'
import { NS, XSD_INTEGER } from '../src/ns.ts'
import { memoryBackend } from '../src/persistence.ts'
import { MemoryPressure } from '../src/retention/pressure.ts'
import { countStore } from './cost-harness.ts'
import { C, EX, id, inGraph, make, MEMBER, RET, shows, sorted } from './fragments-fixture.ts'

const KEEP = 1000
const BATCHES = 24
const PER = 200

describe('a fragmented collection larger than the memory budget', () => {
  it('keeps about ret:keepOwned in memory, costs the same per batch, and loses nothing across a reload', async () => {
    const backend = memoryBackend()
    const h = make({ backend })
    const f = h.store.factory
    const budget = f.namedNode(EX + 'budget')
    h.runtime.apply({ remove: [], add: [f.quad(budget, f.namedNode(NS.rdf + 'type'), f.namedNode(RET + 'MemoryBudget')), f.quad(budget, f.namedNode(RET + 'keepOwned'), f.literal(String(KEEP), f.namedNode(XSD_INTEGER)))] })
    const pressure = new MemoryPressure(h.runtime, { sample: () => ({ wasmBytes: 0, heapBytes: 0 }) })
    await h.runtime.fragments.use(backend)
    const written: Quad[] = []
    const times: number[] = []
    const inMemory: number[] = []
    for (let b = 0; b < BATCHES; b++) {
      const add: Quad[] = []
      for (let i = b * PER; i < (b + 1) * PER; i++) {
        const m = f.namedNode(id(i))
        add.push(f.quad(f.namedNode(C), f.namedNode(MEMBER), m))
        add.push(f.quad(m, f.namedNode(EX + 'at'), f.literal(String(i), f.namedNode(XSD_INTEGER))))
        add.push(f.quad(m, f.namedNode(EX + 'text'), f.literal(`message ${i}`)))
        add.push(f.quad(m, f.namedNode(EX + 'read'), f.literal('true', f.namedNode(NS.xsd + 'boolean'))))
      }
      written.push(...add.map((q) => f.quad(q.subject, q.predicate, q.object, f.namedNode(C))))
      const t0 = performance.now()
      h.runtime.apply({ add, remove: [] })
      await h.runtime.fragments.settled()
      await pressure.step()
      await h.runtime.fragments.settled()
      times.push(performance.now() - t0)
      inMemory.push(inGraph(h.store).length)
    }
    // All of it is about 20 times what is kept; memory holds the budget, the window's fragments and the
    // newest fragment still filling, never more than that.
    expect(written.length).toBeGreaterThan(KEEP * 15)
    for (const n of inMemory.slice(2)) expect(n).toBeLessThanOrEqual(KEEP + 4 * 100)
    // The window shows the newest 20 throughout.
    expect(shows(h.store)).toEqual(Array.from({ length: 20 }, (_, i) => id(BATCHES * PER - 20 + i)).sort())
    // A batch costs about what the first ones did (not the size of what is out of memory).
    const early = Math.max(...times.slice(1, 5))
    const late = Math.max(...times.slice(-4))
    expect(late).toBeLessThan(early * 3 + 20)
    pressure.stop()
    h.runtime.end()
    // A reload: everything written comes back from storage.
    const again = make({ backend })
    await again.runtime.fragments.use(backend)
    await again.runtime.fragments.recall(C, Infinity)
    expect(sorted(inGraph(again.store))).toEqual(sorted(written))
  }, 120_000)
})

describe('the cost of an edit (ground rule 6)', () => {
  // An edit of a member the window shows, with the rest of the collection in memory or out of it: the
  // store is asked the same, whether 2 or 40 fragments are out.
  const edit = async (members: number) => {
    const backend = memoryBackend()
    const h = make({ members, backend })
    await h.runtime.fragments.use(backend)
    await h.runtime.fragments.settled()
    await h.runtime.fragments.relieve('critical')
    await h.runtime.fragments.settled()
    const f = h.store.factory
    const m = f.namedNode(id(members - 1))
    // Once to warm what a first edit prepares, then counted.
    h.runtime.apply({ add: [f.quad(m, f.namedNode(EX + 'flag'), f.literal('a'))], remove: [] })
    await h.runtime.fragments.settled()
    const counters = countStore(h.store)
    h.runtime.apply({ add: [f.quad(m, f.namedNode(EX + 'flag'), f.literal('b'))], remove: h.store.match(m, f.namedNode(EX + 'flag'), null) })
    await h.runtime.fragments.settled()
    const asked = { ...counters }
    const out = h.store.match(null, f.namedNode(RET + 'loaded'), f.literal('false', f.namedNode(NS.xsd + 'boolean'))).length
    return { counters: asked, out }
  }
  it('is the same with few and many fragments out of memory', async () => {
    const small = await edit(100)
    const large = await edit(2000)
    expect(large.out).toBeGreaterThan(small.out * 10)
    expect(large.counters).toEqual(small.counters)
  }, 60_000)
})
