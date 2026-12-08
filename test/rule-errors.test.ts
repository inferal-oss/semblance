import type { Quad } from '@rdfjs/types'
import { describe, expect, it } from 'vitest'
import { EX, todoApp } from '../src/examples/todo.ts'
import type { Engine } from '../src/engine/engine.ts'
import { createStore, loadStore, type StoreKind } from '../src/node/load.ts'
import { MOD, NS } from '../src/ns.ts'
import { memoryBackend, type Backend } from '../src/persistence.ts'
import { quadKey } from '../src/rdf.ts'
import { toHTML } from '../src/render/serialize.ts'
import { Runtime } from '../src/runtime.ts'
import type { GraphStore } from '../src/store/types.ts'
import { mountNavigating } from './harness.ts'
import { inputQuads, SCREEN_LAYERS } from './helpers.ts'

// An error in one rule leaves nothing half-applied (#597): the rest of its batch, the other rules
// and strata, the other projections and every input listener take the change in; the pair that
// threw keeps what it holds, and a later change brings it back. The page is then what a fresh
// mount of the same state is.

const X = 'urn:x:'
const page = EX + 'page'

/**
 * A rule over buttons that notes each button's label under a node it mints, unless the button is
 * flagged `x:breaks`: then it mints a blank node, which the engine refuses (it throws in commit).
 */
const breaking = `
  @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
  <${X}Notes> a sem:Rule ; sem:targets c:Button ; sem:stratum 1 ;
    sem:construct """CONSTRUCT { $this <${X}note> ?n . ?n <${X}label> ?l }
      WHERE { $this a c:Button ; c:label ?l . OPTIONAL { $this <${X}breaks> ?b }
              BIND(IF(BOUND(?b), BNODE(), IRI(CONCAT(STR($this), "/~note"))) AS ?n) }""" .`

/**
 * A rule at a higher stratum that, for a flagged button, types a node it mints as a button: a
 * stratification violation, thrown from inside commit while it retains (propagate dirties the
 * button rules of lower strata).
 */
const violating = `
  @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
  <${X}Spawns> a sem:Rule ; sem:targets c:Button ; sem:stratum 50 ;
    sem:construct """CONSTRUCT { ?x <${X}from> $this . ?x a c:Button } WHERE { $this a c:Button ; <${X}spawns> true . BIND(IRI(CONCAT(STR($this), "/~spawn")) AS ?x) }""" .`

/** A browser tab's address and history, as the navigation effect sees them. */
function tab(start: string) {
  const entries = [new URL(start, 'https://semblance.test/')]
  let at = 0
  const location = {
    get pathname() {
      return entries[at]!.pathname
    },
    get search() {
      return entries[at]!.search
    },
    get hash() {
      return entries[at]!.hash
    },
  }
  const history = {
    state: null as unknown,
    pushState(d: unknown, _u: string, url: string) {
      entries.splice(at + 1, Infinity, new URL(url, entries[at]))
      at++
      history.state = d
    },
    replaceState(d: unknown, _u: string, url: string) {
      entries[at] = new URL(url, entries[at])
      history.state = d
    },
  }
  return {
    location,
    history,
    events: new EventTarget(),
    get url() {
      return location.pathname + location.search + location.hash
    },
  }
}

/** The host's next task: the address is written then. */
const tick = () => new Promise((r) => setTimeout(r, 0))

const derived = (store: GraphStore, engine: Engine) => new Set(store.match(null, null, null, engine.graph).map(quadKey))

/** A projection of exactly `input`, from scratch, in a store of its own. */
function fresh(kind: StoreKind, input: Quad[]) {
  const store = createStore(kind)
  for (const q of input) store.add(store.factory.quad(q.subject, q.predicate, q.object))
  const screen = new Runtime(store).project({ modality: MOD.Screen, layers: SCREEN_LAYERS })
  return { store, screen }
}

/**
 * The engine's books balance: every derived triple's count is the number of pairs whose recorded
 * output holds it, and it is in the store; every recorded reference is a live one.
 */
function balanced(engine: Engine, store: GraphStore) {
  type Ref = { q: Quad; n: number }
  const e = engine as unknown as { outputs: Map<unknown, Map<string, Ref[]>>; refs: Map<number, Ref | Ref[]>; viewerRefs: Map<string, Ref> }
  const held = new Map<Ref, number>()
  for (const byFocus of e.outputs.values()) for (const refs of byFocus.values()) for (const r of refs) held.set(r, (held.get(r) ?? 0) + 1)
  // (What the engine states about its viewer, the language and the prefixes, it holds itself.)
  for (const r of e.viewerRefs.values()) held.set(r, (held.get(r) ?? 0) + 1)
  const live = new Set<{ q: Quad; n: number }>()
  for (const v of e.refs.values()) for (const r of Array.isArray(v) ? v : [v]) live.add(r)
  const wrong: string[] = []
  for (const r of live) {
    if (held.get(r) !== r.n) wrong.push(`${quadKey(r.q)}: counted ${r.n}, held by ${held.get(r) ?? 0}`)
    if (!store.has(r.q)) wrong.push(`${quadKey(r.q)}: not in the store`)
  }
  for (const r of held.keys()) if (!live.has(r)) wrong.push(`${quadKey(r.q)}: held, but released`)
  return wrong
}

describe('an error in one rule (#597)', () => {
  it.each(['oxigraph', 'wat'] as const)('%s: the rest of the batch and the other rules take the change in; a later change brings the pair back', (kind) => {
    const store = loadStore(kind, todoApp(3), breaking)
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen, layers: SCREEN_LAYERS })
    const f = store.factory
    const add = f.namedNode(EX + 'add')
    const density = f.namedNode(EX + 'density')
    const label = f.namedNode(NS.c + 'label')
    const note = (b: string) => store.match(f.namedNode(b + '/~note'), f.namedNode(X + 'label'), null, screen.engine.graph).map((q) => q.object.value)
    expect(note(EX + 'add')).toHaveLength(1)
    // One change: ex:add breaks the rule, ex:density and ex:add are relabelled.
    expect(() =>
      runtime.apply({
        remove: [...store.match(density, label, null, f.defaultGraph()), ...store.match(add, label, null, f.defaultGraph())],
        add: [f.quad(add, f.namedNode(X + 'breaks'), f.literal('true')), f.quad(density, label, f.literal('Roomy')), f.quad(add, label, f.literal('Put'))],
      }),
    ).toThrow(/blank node/)
    // The rest of the rule's batch was evaluated, and the other rules too (the button shows its new label).
    expect(note(EX + 'density')).toEqual(['Roomy'])
    expect(toHTML(screen.index, page)).toContain('>Roomy</button>')
    expect(toHTML(screen.index, page)).toContain('>Put</button>')
    expect(balanced(screen.engine, store)).toEqual([])
    // A later change (the flag goes): the pair is evaluated again, and the page is a fresh one's.
    runtime.apply({ remove: store.match(add, f.namedNode(X + 'breaks'), null, f.defaultGraph()), add: [] })
    expect(note(EX + 'add')).toEqual(['Put'])
    const other = fresh(kind, inputQuads(store))
    expect(derived(store, screen.engine)).toEqual(derived(other.store, other.screen.engine))
    expect(toHTML(screen.index, page)).toBe(toHTML(other.screen.index, page))
    expect(balanced(screen.engine, store)).toEqual([])
  })

  it('a commit that throws while it retains records what it retained', () => {
    const store = loadStore('oxigraph', todoApp(1), violating)
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen, layers: SCREEN_LAYERS })
    const f = store.factory
    const add = f.namedNode(EX + 'add')
    expect(() => runtime.apply({ remove: [], add: [f.quad(add, f.namedNode(X + 'spawns'), f.literal('true', f.namedNode(NS.xsd + 'boolean')))] })).toThrow(/Stratification violation/)
    expect(balanced(screen.engine, store)).toEqual([])
  })

  it('a projection that throws does not keep the change from the others, nor from input listeners', () => {
    const store = loadStore('oxigraph', todoApp(3), breaking)
    const runtime = new Runtime(store)
    const heard: string[] = []
    runtime.onInput((_g, d) => heard.push(...d.add.map((q) => q.predicate.value)))
    // The text projection is stepped after the screen one, which throws (both have the rule).
    const screen = runtime.project({ modality: MOD.Screen, layers: SCREEN_LAYERS })
    const text = runtime.project({ modality: MOD.Text })
    const f = store.factory
    const add = f.namedNode(EX + 'add')
    const label = f.namedNode(NS.c + 'label')
    expect(() =>
      runtime.apply({
        remove: store.match(add, label, null, f.defaultGraph()),
        add: [f.quad(add, f.namedNode(X + 'breaks'), f.literal('true')), f.quad(add, label, f.literal('Put'))],
      }),
    ).toThrow(/blank node/)
    expect(heard).toContain(X + 'breaks')
    expect(toHTML(screen.index, page)).toContain('>Put</button>')
    // The text projection took the change in too.
    expect([...derived(store, text.engine)].some((k) => k.includes('"Put"'))).toBe(true)
  })

  it('a tick that throws still reaches storage and the address; the page is as without the error, and reloads the same', async () => {
    const UI = 'https://semblance.dev/demo#'
    const storage = (): Record<string, Backend> => ({ [NS.per + 'Session']: memoryBackend(), [NS.per + 'Device']: memoryBackend(), [NS.per + 'Database']: memoryBackend() })
    const open = async (start: string, backends: Record<string, Backend>) => {
      const t = tab(start)
      const h = await mountNavigating({ location: t.location, history: t.history, events: t.events }, backends)
      h.runtime.load(breaking)
      h.shell.flush()
      await tick()
      return { ...h, tab: t }
    }
    /** To the docs in one tick with a button flagged (when `breaks`), the flag gone, then to the components. */
    const visit = async (h: Awaited<ReturnType<typeof open>>, breaks: boolean) => {
      const f = h.store.factory
      const app = f.namedNode(UI + 'app')
      const pageOf = f.namedNode(UI + 'page')
      // A button the page shows (the site evaluates what is shown).
      const button = h.store.match(null, f.namedNode(NS.rdf + 'type'), f.namedNode(NS.c + 'Button'), f.defaultGraph()).find((q) => h.screen.engine.demand?.(q.subject.value))!.subject
      const flag = f.quad(button, f.namedNode(X + 'breaks'), f.literal('true'))
      const toDocs = () => h.runtime.apply({ remove: h.store.match(app, pageOf, null, f.defaultGraph()), add: [...(breaks ? [flag] : []), f.quad(app, pageOf, f.namedNode(UI + 'Docs'))] })
      if (breaks) expect(toDocs).toThrow(/blank node/)
      else toDocs()
      h.shell.flush()
      await tick()
      // The address followed the page, though a rule threw.
      expect(h.tab.url).toMatch(/^\/docs\//)
      h.runtime.apply({ remove: h.store.match(button, f.namedNode(X + 'breaks'), null, f.defaultGraph()), add: [] })
      h.runtime.apply({ remove: h.store.match(app, pageOf, null, f.defaultGraph()), add: [f.quad(app, pageOf, f.namedNode(UI + 'Components'))] })
      h.shell.flush()
      await tick()
      expect(h.tab.url).toMatch(/^\/components\//)
      await h.persistence!.flush()
    }
    const backends = storage()
    const broken = await open('/', backends)
    await visit(broken, true)
    const clean = await open('/', storage())
    await visit(clean, false)
    expect(broken.tab.url).toBe(clean.tab.url)
    expect(broken.document.getElementById('app')!.innerHTML).toBe(clean.document.getElementById('app')!.innerHTML)
    expect(derived(broken.store, broken.screen.engine)).toEqual(derived(clean.store, clean.screen.engine))
    // Reloaded at that address with what was stored: the same place.
    const again = await open(broken.tab.url, backends)
    const f = again.store.factory
    expect(again.store.match(f.namedNode(UI + 'app'), f.namedNode(UI + 'page'), null, f.defaultGraph())[0]?.object.value).toBe(UI + 'Components')
    expect(again.tab.url).toBe(broken.tab.url)
  }, 600_000)
})
