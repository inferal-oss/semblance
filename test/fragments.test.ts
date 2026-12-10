// Owned data out of memory (docs/RETENTION.md §9): a fragmented collection's members leave memory a fragment
// at a time, written to storage first, and come back when a reader needs them; no reader sees part as all.
import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/behaviour/events.ts'
import { NS } from '../src/ns.ts'
import { toHTML } from '../src/render/serialize.ts'
import { classify } from '../src/retention/readers.ts'
import { C, EX, id, inGraph, make, MEMBER, nodes, one, RET, shows, sorted } from './fragments-fixture.ts'

describe('fragmented collections', () => {
  it('builds fragments from what memory holds, writes them, and keeps a node for each', async () => {
    const h = make({ members: 200 })
    expect(nodes(h.store).length).toBeGreaterThanOrEqual(6)
    expect(nodes(h.store).length).toBeLessThanOrEqual(12)
    const counts = nodes(h.store).map((q) => Number(one(h.store, q.subject.value, RET + 'count')))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(200)
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    expect(await h.backend.get(`semblance:frag:${C}|list`)).toBeTruthy()
    expect(await h.backend.get(`semblance:frag:${C}|m|${id(7)}`)).toBeTruthy()
    // The newest 20 are shown.
    expect(shows(h.store)).toEqual(Array.from({ length: 20 }, (_, i) => id(180 + i)))
  })

  it('lets fragments no reader needs leave, and brings them back for a window', async () => {
    const h = make({ members: 200 })
    const all = sorted(inGraph(h.store))
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    const freed = await h.runtime.fragments.relieve('critical')
    expect(freed).toBeGreaterThan(0)
    expect(inGraph(h.store).length).toBeLessThan(all.length / 2)
    expect(Number(one(h.store, C + '/~horizon', RET + 'offloaded'))).toBeGreaterThan(100)
    // The window still shows its 20, in memory.
    expect(shows(h.store)).toHaveLength(20)
    // A window that grows brings its fragments back, as one change, then shows them.
    const f = h.store.factory
    h.runtime.apply({ remove: h.store.match(f.namedNode(EX + 'win'), f.namedNode(RET + 'size'), null, f.defaultGraph()), add: [f.quad(f.namedNode(EX + 'win'), f.namedNode(RET + 'size'), f.literal('150', f.namedNode(NS.xsd + 'integer')))] })
    await h.runtime.fragments.settled()
    expect(shows(h.store)).toEqual(Array.from({ length: 150 }, (_, i) => id(50 + i)))
    await h.runtime.fragments.recall(C, Infinity)
    expect(sorted(inGraph(h.store))).toEqual(all)
  })

  it('loses nothing across a reload: the nodes come back, then what windows need', async () => {
    const h = make({ members: 200 })
    const all = sorted(inGraph(h.store))
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    await h.runtime.fragments.relieve('critical')
    h.runtime.end()
    const again = make({ backend: h.backend })
    await again.runtime.fragments.use(h.backend)
    await again.runtime.fragments.settled()
    const counts = nodes(again.store).map((q) => Number(one(again.store, q.subject.value, RET + 'count')))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(200)
    expect(shows(again.store)).toEqual(Array.from({ length: 20 }, (_, i) => id(180 + i)))
    expect(inGraph(again.store).length).toBeLessThan(all.length)
    await again.runtime.fragments.recall(C, Infinity)
    expect(sorted(inGraph(again.store))).toEqual(all)
  })

  it('holds a write to a member out of memory until its fragment is in, then applies it', async () => {
    const h = make({ members: 200 })
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    await h.runtime.fragments.relieve('critical')
    const f = h.store.factory
    const m = f.namedNode(id(3))
    expect(h.store.match(m, null, null, f.namedNode(C))).toHaveLength(0)
    h.runtime.apply({ add: [f.quad(m, f.namedNode(EX + 'flag'), f.literal('x'))], remove: [] })
    // Not in the input graph, and not applied yet.
    expect(h.store.match(m, f.namedNode(EX + 'flag'), null)).toHaveLength(0)
    await h.runtime.fragments.settled()
    expect(h.store.match(m, f.namedNode(EX + 'flag'), null, f.namedNode(C))).toHaveLength(1)
    expect(h.store.match(m, f.namedNode(EX + 'text'), null, f.namedNode(C))).toHaveLength(1)
    // Written: a reload has it.
    await h.runtime.fragments.flush()
    const again = make({ backend: h.backend })
    await again.runtime.fragments.use(h.backend)
    await again.runtime.fragments.recall(C, Infinity)
    expect(again.store.match(m, f.namedNode(EX + 'flag'), null, again.store.factory.namedNode(C))).toHaveLength(1)
  })

  it('routes a new member written to the input graph into its collection, and the window follows it', async () => {
    const h = make({ members: 50 })
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    const f = h.store.factory
    const m = f.namedNode(`${C}/~m-new`)
    h.runtime.apply({
      add: [f.quad(f.namedNode(C), f.namedNode(MEMBER), m), f.quad(m, f.namedNode(EX + 'at'), f.literal('999', f.namedNode(NS.xsd + 'integer'))), f.quad(m, f.namedNode(EX + 'text'), f.literal('hi'))],
      remove: [],
    })
    expect(h.store.match(m, null, null, f.defaultGraph())).toHaveLength(0)
    expect(h.store.match(m, null, null, f.namedNode(C))).toHaveLength(2)
    expect(shows(h.store)).toContain(m.value)
    expect(shows(h.store)).toHaveLength(20)
    expect(shows(h.store)).not.toContain(id(30))
  })

  it('splits a fragment that grows past twice its size', () => {
    const h = make({ members: 20 })
    const before = nodes(h.store).length
    const f = h.store.factory
    for (let i = 20; i < 120; i++) {
      const m = f.namedNode(id(i))
      h.runtime.apply({ add: [f.quad(f.namedNode(C), f.namedNode(MEMBER), m), f.quad(m, f.namedNode(EX + 'at'), f.literal(String(i), f.namedNode(NS.xsd + 'integer'))), f.quad(m, f.namedNode(EX + 'text'), f.literal('x'))], remove: [] })
    }
    expect(nodes(h.store).length).toBeGreaterThan(before + 1)
    for (const q of nodes(h.store)) expect(Number(one(h.store, q.subject.value, RET + 'count'))).toBeLessThanOrEqual(70)
  })

  it("keeps each fragment's summary on its node, in memory or not", async () => {
    const h = make({ members: 200 })
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    const unread = () => nodes(h.store).reduce((n, q) => n + Number(one(h.store, q.subject.value, EX + 'unread') ?? 0), 0)
    const expected = Array.from({ length: 200 }, (_, i) => i).filter((i) => i % 3 === 0).length
    expect(unread()).toBe(expected)
    await h.runtime.fragments.relieve('critical')
    expect(unread()).toBe(expected)
    const again = make({ backend: h.backend })
    await again.runtime.fragments.use(h.backend)
    await again.runtime.fragments.settled()
    expect(nodes(again.store).reduce((n, q) => n + Number(one(again.store, q.subject.value, EX + 'unread') ?? 0), 0)).toBe(expected)
  })

  it('keeps a collection a shown whole reader reads in memory; a whole reader shown later waits for all of it', async () => {
    const h = make({ members: 200, total: true })
    const total = () => toHTML(h.screen.index, EX + 'total')
    expect(total()).toContain('total 200')
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    expect(await h.runtime.fragments.relieve('critical')).toBe(0)
    // Not a component any more: nothing reads all of it, and its fragments leave.
    const f = h.store.factory
    const typed = f.quad(f.namedNode(EX + 'total'), f.namedNode(NS.rdf + 'type'), f.namedNode(EX + 'Total'))
    h.runtime.apply({ add: [], remove: [typed] })
    expect(await h.runtime.fragments.relieve('critical')).toBeGreaterThan(0)
    // Shown again: it waits (never a count of part of it), then counts all of it.
    h.runtime.apply({ add: [typed], remove: [] })
    expect(total()).not.toMatch(/total (?!200)\d+/)
    await h.runtime.fragments.settled()
    expect(total()).toContain('total 200')
  })

  it("holds an event whose reaction reads all of a collection until it is in, then applies it to every member", async () => {
    const h = make({ members: 200, reaction: true })
    await h.runtime.fragments.use(h.backend)
    await h.runtime.fragments.settled()
    await h.runtime.fragments.relieve('critical')
    const bus = new EventBus(h.runtime, h.screen)
    bus.emit(NS.beh + 'Click', EX + 'readAll')
    await h.runtime.fragments.settled()
    await h.runtime.fragments.recall(C, Infinity)
    const f = h.store.factory
    expect(h.store.match(null, f.namedNode(EX + 'read'), f.literal('false', f.namedNode(NS.xsd + 'boolean')), f.namedNode(C))).toHaveLength(0)
    expect(h.store.match(null, f.namedNode(EX + 'read'), null, f.namedNode(C))).toHaveLength(200)
  })

  it('a change the router passes on is one call of apply or write: what wraps them sees it once (#694)', () => {
    const h = make({ members: 20 })
    expect(h.runtime.router).toBeDefined()
    const f = h.store.factory
    const calls: string[] = []
    const apply = h.runtime.apply.bind(h.runtime)
    const write = h.runtime.write.bind(h.runtime)
    h.runtime.apply = (d) => (calls.push('apply'), apply(d))
    h.runtime.write = (g, d) => (calls.push('write'), write(g, d))
    // Not about a member: the router leaves it, and it applies as asked.
    const flag = f.quad(f.namedNode(EX + 'flag'), f.namedNode(EX + 'on'), f.literal('true'))
    expect(h.runtime.apply({ add: [flag], remove: [] }).add).toHaveLength(1)
    expect(h.store.has(flag)).toBe(true)
    h.runtime.write(EX + 'notes', { add: [f.quad(f.namedNode(EX + 'flag'), f.namedNode(EX + 'note'), f.literal('n'))], remove: [] })
    expect(calls).toEqual(['apply', 'write'])
  })
})

describe('readers of a fragmented collection, by their SPARQL', () => {
  const c = [{ iri: C, graph: C, follows: [EX + 'replyTo'] }]
  const P = `PREFIX ret: <${RET}> PREFIX ex: <${EX}> PREFIX tree: <${NS.tree}>\n`
  const kind = (q: string) => classify(P + q, c).get(C)
  it('windowed: members a window shows, the focus, and one hop of a followed link', () => {
    expect(kind(`CONSTRUCT { $this ex:item ?m } WHERE { $this ex:window ?w . ?w ret:shows ?m . GRAPH <${C}> { ?m ex:text ?t } }`)).toBe('windowed')
    expect(kind(`CONSTRUCT { $this ex:t ?t } WHERE { GRAPH <${C}> { $this ex:text ?t } }`)).toBe('windowed')
    expect(kind(`CONSTRUCT { $this ex:q ?t } WHERE { GRAPH <${C}> { $member ex:replyTo ?r . ?r ex:text ?t } }`)).toBe('windowed')
  })
  it('whole: a scan, an aggregate, the membership, two hops, a member named in the text', () => {
    expect(kind(`CONSTRUCT { $this ex:n ?m } WHERE { GRAPH <${C}> { ?m ex:text ?t } }`)).toBe('whole')
    expect(kind(`CONSTRUCT { $this ex:n ?n } WHERE { { SELECT (COUNT(?m) AS ?n) WHERE { GRAPH <${C}> { ?m ex:text ?t } } } }`)).toBe('whole')
    expect(kind(`CONSTRUCT { $this ex:n ?m } WHERE { GRAPH <${C}> { $this tree:member ?m } }`)).toBe('whole')
    expect(kind(`CONSTRUCT { $this ex:q ?t } WHERE { GRAPH <${C}> { $this ex:replyTo ?r . ?r ex:replyTo ?r2 . ?r2 ex:text ?t } }`)).toBe('whole')
    expect(kind(`CONSTRUCT { $this ex:n ?t } WHERE { GRAPH <${C}> { <${C}/~m-1> ex:text ?t } }`)).toBe('whole')
    expect(kind(`CONSTRUCT { $this ex:n 1 } WHERE { FILTER NOT EXISTS { GRAPH <${C}> { ?m ex:read false } } }`)).toBe('whole')
  })
  it('none: what does not read its graph (a summary reads fragment nodes; a variable graph reads what is in memory)', () => {
    expect(kind(`CONSTRUCT { $this ex:n ?m } WHERE { GRAPH ?g { ?m ex:text ?t } }`)).toBeUndefined()
    expect(kind(`CONSTRUCT { $this ex:n 1 } WHERE { $this ex:a ?a . FILTER NOT EXISTS { GRAPH ?any { ?a ex:b ?b } } }`)).toBeUndefined()
    expect(kind(`CONSTRUCT { $this ex:n ?n } WHERE { ?f ret:of <${C}> ; ex:unread ?n }`)).toBeUndefined()
    expect(kind(`CONSTRUCT { $this ex:n ?m } WHERE { $this ex:text ?m }`)).toBeUndefined()
  })
})
