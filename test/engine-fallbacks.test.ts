// What the engine falls back on stays fallen back on: a rule whose maintained view was rejected is
// evaluated from then on (#599); a change that defines rules still re-runs what reads where we are
// (#604).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { MOD, NS } from '../src/ns.ts'
import { parseTurtle } from '../src/parse-turtle.ts'
import { Runtime } from '../src/runtime.ts'
import { mountSite } from './harness.ts'

const X = 'https://example.org/fallback#'

/**
 * x:Shows reads what x:Doubles derives (a projection's derived graph), which its view (iv:Incremental)
 * cannot see: the one-time check finds the view differs, and the rule is evaluated as usual.
 */
const rules = (incremental: boolean) => `
@prefix x: <${X}> .
@prefix sem: <https://semblance.dev/ns/core#> .
@prefix iv: <https://semblance.dev/ns/view#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
x:prefixes sh:declare [ sh:prefix "x" ; sh:namespace "${X}"^^xsd:anyURI ] .
x:Doubles a sem:Rule ; sem:targets x:Thing ; sem:stratum 0 ;
    sem:construct """CONSTRUCT { $this x:doubled ?d } WHERE { $this x:n ?n BIND(?n * 2 AS ?d) }""" .
x:Shows a sem:Rule ; sem:targets x:Thing ; sem:stratum 1 ;${incremental ? ' iv:strategy iv:Incremental ;' : ''}
    sem:construct """CONSTRUCT { ?r x:shows ?d } WHERE { $this x:doubled ?d BIND(IRI(CONCAT(STR($this), "/~r")) AS ?r) }""" .
x:t1 a x:Thing ; x:n 1 .
x:t2 a x:Thing ; x:n 2 .
`

function setup(incremental: boolean) {
  const store = loadStore('oxigraph', rules(incremental))
  const runtime = new Runtime(store)
  const screen = runtime.project({ modality: MOD.Screen, name: incremental ? 'inc' : 'plain' })
  const f = store.factory
  const nn = (s: string) => f.namedNode(X + s)
  const int = (v: number) => f.literal(String(v), f.namedNode(NS.xsd + 'integer'))
  const set = (thing: string, n: number) => runtime.apply({ remove: store.match(nn(thing), nn('n'), null), add: [f.quad(nn(thing), nn('n'), int(n))] })
  const out = () =>
    store
      .match(null, f.namedNode(X + 'shows'), null, screen.engine.graph)
      .map((q) => `${q.subject.value.replace(X, '')} ${q.object.value}`)
      .sort()
  return { set, out }
}

describe('a maintained rule whose view was rejected (#599)', () => {
  afterEach(() => void vi.restoreAllMocks())

  it('stays evaluated: after two later changes its output is still its evaluation', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const inc = setup(true)
    const plain = setup(false)
    expect(inc.out()).toEqual(['t1/~r 2', 't2/~r 4'])
    expect(inc.out()).toEqual(plain.out())
    for (const [thing, n] of [['t1', 5], ['t2', 7]] as const) {
      inc.set(thing, n)
      plain.set(thing, n)
      expect(inc.out()).toEqual(plain.out())
    }
    expect(inc.out()).toEqual(['t1/~r 10', 't2/~r 14'])
    // Warned once: the view was not hosted again after it was rejected.
    expect(warned.mock.calls.filter(([m]) => String(m).includes('differs from its evaluation'))).toHaveLength(1)
  })
})

describe('a change that defines rules (#604)', () => {
  const UI = 'https://semblance.dev/demo#'
  type Site = ReturnType<typeof mountSite>
  const hrefs = (h: Site) =>
    h.store
      .match(null, h.store.factory.namedNode(NS.nav + 'href'), null, h.screen.engine.graph)
      .map((q) => `${q.subject.value} ${q.object.value}`)
      .sort()
  /** The language changes to Ukrainian, in one tick with what `extra` (Turtle) adds. */
  const toUkrainian = (h: Site, extra = '') => {
    const f = h.store.factory
    const app = f.namedNode(UI + 'app')
    const language = f.namedNode(NS.l10n + 'language')
    h.runtime.apply({ remove: h.store.match(app, language, null, f.defaultGraph()), add: [f.quad(app, language, f.namedNode(NS.l10n + 'Ukrainian')), ...parseTurtle(extra, f)] })
    h.shell.flush()
  }

  it('still re-runs what reads where we are (link destinations keep the language)', () => {
    const both = mountSite()
    toUkrainian(
      both,
      `@prefix sem: <${NS.sem}> .
       <urn:x:Arrived> a sem:Rule ; sem:targets <urn:x:Nothing> ; sem:stratum 1 ;
         sem:construct """CONSTRUCT { $this <urn:x:p> 1 } WHERE { $this a <urn:x:Nothing> }""" .`,
    )
    const alone = mountSite()
    toUkrainian(alone)
    const links = hrefs(alone)
    expect(links.some((l) => l.includes('/uk/'))).toBe(true)
    expect(hrefs(both)).toEqual(links)
  }, 600_000)
})
