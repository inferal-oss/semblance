// A reaction that throws, a recording that throws, and reactions that disagree (#598): driven
// through events (the bus, and the scheduler's beh:Due events on a manual clock).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManualClock } from '../src/behaviour/clock.ts'
import { EventBus } from '../src/behaviour/events.ts'
import { Scheduler } from '../src/behaviour/schedule.ts'
import { loadStore } from '../src/node/load.ts'
import { BEH, EVENTS_GRAPH, LDES, MOD, NS } from '../src/ns.ts'
import { Runtime } from '../src/runtime.ts'

const EX = 'https://example.org/failing#'
const PREFIXES = `@prefix ex: <${EX}> . @prefix beh: <https://semblance.dev/ns/behaviour#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix sem: <https://semblance.dev/ns/core#> . @prefix owl: <http://www.w3.org/2002/07/owl#> .`

/** Counting `?node ex:count ?n` up by one, as a reaction's two halves. */
const countUp = (node: string) => `beh:deletes """PREFIX ex: <${EX}> CONSTRUCT { ${node} ex:count ?n } WHERE { ${node} ex:count ?n }""" ;
  beh:inserts """PREFIX ex: <${EX}> CONSTRUCT { ${node} ex:count ?next } WHERE { ${node} ex:count ?n BIND(?n + 1 AS ?next) }"""`

function app(ttl: string) {
  const store = loadStore('oxigraph', PREFIXES + '\n' + ttl)
  const runtime = new Runtime(store)
  const screen = runtime.project({ modality: MOD.Screen, name: 'screen' })
  const clock = new ManualClock()
  const bus = new EventBus(runtime, screen, {
    clock,
    functions: {
      boom: () => {
        throw new Error('boom')
      },
    },
  })
  const f = store.factory
  const count = (node: string) => Number(store.match(f.namedNode(EX + node), f.namedNode(EX + 'count'), null, f.defaultGraph())[0]?.object.value)
  const events = () => store.match(null, null, null, f.namedNode(EVENTS_GRAPH)).length
  const members = () => store.match(f.namedNode(BEH.ChangeLog), f.namedNode(LDES.member), null, f.namedNode(EVENTS_GRAPH)).length
  return { store, runtime, bus, clock, f, count, events, members }
}

afterEach(() => vi.restoreAllMocks())

describe('a reaction that throws', () => {
  it('leaves none of its event in the events graph', () => {
    const h = app(`
ex:button ex:count 0 .
ex:Count a beh:Reaction ; beh:when beh:Click ; beh:source ex:button ; ${countUp('ex:button')} .
ex:broken ex:count 0 .
ex:Broken a beh:Reaction ; beh:when beh:Click ; beh:source ex:broken ; sem:function "boom" .`)
    const before = h.events()
    expect(() => h.bus.emit(BEH.Click, EX + 'broken')).toThrow('boom')
    expect(h.events()).toBe(before)
    // The bus goes on: the next event is recorded as usual.
    h.bus.emit(BEH.Click, EX + 'button')
    expect(h.count('button')).toBe(1)
    expect(h.members()).toBe(1)
  })
})

describe('a recording that throws', () => {
  it('takes back the change it applied: the change and its member together or not at all', () => {
    const h = app(`
ex:button ex:count 0 .
ex:Count a beh:Reaction ; beh:when beh:Click ; beh:source ex:button ; ${countUp('ex:button')} .`)
    const before = h.events()
    const log = vi.spyOn(h.runtime, 'log').mockImplementationOnce(() => {
      throw new Error('the log is full')
    })
    expect(() => h.bus.emit(BEH.Click, EX + 'button')).toThrow('the log is full')
    expect(h.count('button')).toBe(0)
    expect(h.events()).toBe(before)
    expect(h.members()).toBe(0)
    log.mockRestore()
    h.bus.emit(BEH.Click, EX + 'button')
    expect(h.count('button')).toBe(1)
    expect(h.members()).toBe(1)
  })
})

describe('a due node whose reaction throws', () => {
  it('is reported and spent; the others fire, and the timer is armed again', () => {
    const h = app(`
ex:broken ex:count 0 ; beh:dueAt "2026-01-01T09:00:01Z"^^xsd:dateTime .
ex:Broken a beh:Reaction ; beh:when beh:Due ; beh:source ex:broken ; sem:function "boom" .
ex:now ex:count 0 ; beh:dueAt "2026-01-01T09:00:01Z"^^xsd:dateTime .
ex:Now a beh:Reaction ; beh:when beh:Due ; beh:source ex:now ; ${countUp('ex:now')} .
ex:later ex:count 0 ; beh:dueAt "2026-01-01T09:00:02Z"^^xsd:dateTime .
ex:Later a beh:Reaction ; beh:when beh:Due ; beh:source ex:later ; ${countUp('ex:later')} .`)
    const failed: string[] = []
    const scheduler = new Scheduler(h.bus, { onError: (e, node) => failed.push(`${node.value}: ${(e as Error).message}`) })
    scheduler.attach()
    // ex:broken sorts first at the same time; ex:now fires all the same.
    h.clock.advance(1000)
    expect(failed).toEqual([EX + 'broken: boom'])
    expect(h.count('now')).toBe(1)
    expect(h.store.match(h.f.namedNode(EX + 'broken'), h.f.namedNode(NS.beh + 'dueAt'), null, h.f.defaultGraph())).toEqual([])
    expect(scheduler.pending().map((p) => p.node.value)).toEqual([EX + 'later'])
    // The timer for what is due later is armed again.
    h.clock.advance(1000)
    expect(h.count('later')).toBe(1)
    expect(failed).toHaveLength(1)
    expect(scheduler.pending()).toEqual([])
  })
})

describe('two reactions to one event that set one single-valued property', () => {
  it('are reported once, whether both replace the value or the property is functional', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = app(`
ex:panel ex:mode "a" ; ex:side "left" .
ex:side a owl:FunctionalProperty .
ex:ToB a beh:Reaction ; beh:when beh:Click ; beh:source ex:panel ;
  beh:deletes """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode ?m } WHERE { ex:panel ex:mode ?m }""" ;
  beh:inserts """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode "b" ; ex:side "right" ; ex:tag "x" } WHERE {}""" .
ex:ToC a beh:Reaction ; beh:when beh:Click ; beh:source ex:panel ;
  beh:deletes """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode ?m } WHERE { ex:panel ex:mode ?m }""" ;
  beh:inserts """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode "c" ; ex:side "top" ; ex:tag "y" } WHERE {}""" .`)
    h.bus.emit(BEH.Click, EX + 'panel')
    const said = warn.mock.calls.map((c) => String(c[0]))
    expect(said.filter((m) => m.includes(EX + 'mode'))).toHaveLength(1)
    expect(said.filter((m) => m.includes(EX + 'side'))).toHaveLength(1)
    // A property neither replaced nor declared functional may have several values.
    expect(said.filter((m) => m.includes(EX + 'tag'))).toHaveLength(0)
    // Once per pair and property.
    h.bus.emit(BEH.Click, EX + 'panel')
    expect(warn.mock.calls).toHaveLength(said.length)
  })

  it('are not reported when they agree', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = app(`
ex:panel ex:mode "a" .
ex:One a beh:Reaction ; beh:when beh:Click ; beh:source ex:panel ;
  beh:deletes """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode ?m } WHERE { ex:panel ex:mode ?m }""" ;
  beh:inserts """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode "b" } WHERE {}""" .
ex:Two a beh:Reaction ; beh:when beh:Click ; beh:source ex:panel ;
  beh:deletes """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode ?m } WHERE { ex:panel ex:mode ?m }""" ;
  beh:inserts """PREFIX ex: <${EX}> CONSTRUCT { ex:panel ex:mode "b" } WHERE {}""" .`)
    h.bus.emit(BEH.Click, EX + 'panel')
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('both set'))).toHaveLength(0)
  })
})
