import { describe, expect, it } from 'vitest'
import { EX, todoApp } from '../src/examples/todo.ts'
import { createStore, loadStore, type StoreKind } from '../src/node/load.ts'
import { A11Y, C, MOD, NS, SEM, STY } from '../src/ns.ts'
import type { Delta } from '../src/rdf.ts'
import { toHTML, toText } from '../src/render/serialize.ts'
import { Runtime } from '../src/runtime.ts'
import type { FnRule } from '../src/engine/context.ts'
import { loadRules } from '../src/engine/rules.ts'
import { ALL_LAYERS, inputQuads, SCREEN_LAYERS, setup, todo } from './helpers.ts'

const page = EX + 'page'

/** Rebuild the same input in a fresh store and project it from scratch. */
/** A projection of exactly `input` (ontology included), from scratch, in a store of its own. */
function fresh(kind: StoreKind, input: ReturnType<typeof inputQuads>, opts: Parameters<Runtime['project']>[0]) {
  const store = createStore(kind)
  for (const q of input) store.add(store.factory.quad(q.subject, q.predicate, q.object))
  return Object.assign(
    new Runtime(store).project(opts, (e) => {
      throw e
    }),
    { dispose: () => store.dispose?.() },
  )
}

describe('implementations', () => {
  const reference = (() => {
    const { screen } = setup('oxigraph', { prefer: 'sparql' })
    return toHTML(screen.index, page)
  })()

  it('renders the expected structure', () => {
    expect(reference).toContain('<ul aria-label="Todos" data-sem-c="list">')
    expect(reference).toContain('<h1 data-sem-c="heading">Todos</h1>')
    expect(reference).toContain('<button data-sem-c="button" data-sem-intent="primary" type="button">Add</button>')
    expect(reference).toContain(`<label for="${EX}newTodo/~input">New todo</label>`)
    // ex:priority is 0, 9, 8, 7, 6 for t1..t5
    const order = [...reference.matchAll(/<label for="[^"]+~check">([^<]+)</g)].map((m) => m[1])
    expect(order).toEqual([
      'Write the core ontology',
      'Draw the provenance overlay',
      'Wire up behaviour',
      'Benchmark the stores',
      'Sketch the style layer',
    ])
  })

  it.each([
    ['oxigraph', 'function'],
    ['hybrid', 'sparql'],
    ['hybrid', 'function'],
    ['n3', 'function'],
    ['wat', 'sparql'],
    ['wat', 'function'],
    ['rust', 'sparql'],
    ['rust', 'function'],
  ] as const)('%s + %s renders the same HTML as oxigraph + sparql', (kind, prefer) => {
    const { screen } = setup(kind, { prefer })
    expect(toHTML(screen.index, page)).toBe(reference)
  })

  it('bulk and per-focus SPARQL evaluation agree', () => {
    const bulk = setup('oxigraph', { prefer: 'sparql', bulkThreshold: 1 }, 40)
    const single = setup('oxigraph', { prefer: 'sparql', bulkThreshold: Infinity }, 40)
    expect(bulk.screen.engine.stats.bulkQueries).toBeGreaterThan(0)
    expect(single.screen.engine.stats.bulkQueries).toBe(0)
    expect(toHTML(bulk.screen.index, page)).toBe(toHTML(single.screen.index, page))
  })

  it('projects the same graph onto the text modality', () => {
    const { runtime } = setup('oxigraph')
    const text = runtime.project({ modality: MOD.Text, name: 'text' })
    expect(toText(text.index, page)).toBe(
      [
        '# TODOS',
        'New todo: [_]',
        '  Lower priority numbers sort first.',
        '[ Add ] [ Toggle density ]',
        '  [x] Write the core ontology',
        '  [ ] Draw the provenance overlay',
        '  [x] Wire up behaviour',
        '  [ ] Benchmark the stores',
        '  [ ] Sketch the style layer',
      ].join('\n'),
    )
  })
})

describe('incremental updates', () => {
  const steps = (t: ReturnType<typeof todo>): [string, Delta][] => [
    ['toggle an item', t.set('t2', 'done', true)],
    ['rename an item', t.set('t3', NS.rdfs + 'label', 'Renamed')],
    ['reorder an item', t.set('t5', 'priority', -10)],
    ['add an item', t.addItem('t99', 'Brand new', 3)],
    ['remove an item', t.removeItem('t1')],
    ['type into the field', t.set('newTodo', C.value, 'hello')],
    ['show a validation error', t.set('newTodo', C.error, 'Required')],
    ['clear the error', t.set('newTodo', C.error, undefined)],
    ['change density', t.set('page', STY.density, undefined)],
    ['relabel the list', t.set('todos', C.label, 'Things')],
    ['change the sort key', { remove: t.set('todos', C.orderProperty, undefined).remove, add: [] }],
    ['remove a component from its stack', t.set('actions', C.children, undefined)],
  ]

  // Exact dependencies (docs/IVM.md, phase 3): SPARQL rules re-run from their own patterns, what they
  // declare (sem:follows, sem:watches, sem:readsMinted) ignored - and still match a from-scratch run.
  for (const [kind, prefer, exact] of [
    ['oxigraph', 'sparql', false],
    ['n3', 'function', false],
    ['wat', 'sparql', false],
    ['rust', 'sparql', false],
    ['wat', 'sparql', true],
  ] as const) {
    it(`matches a from-scratch projection after every step (${kind} + ${prefer}${exact ? ', exact dependencies' : ''})`, () => {
      const opts = { modality: MOD.Screen, layers: ALL_LAYERS, prefer, provenance: kind !== 'n3', exactDependencies: exact }
      const layers = kind === 'n3' ? SCREEN_LAYERS : ALL_LAYERS
      const { store, runtime, screen } = setup(kind, { ...opts, layers })
      const text = runtime.project({ modality: MOD.Text, prefer, name: 'text', exactDependencies: exact })
      for (const [name, delta] of steps(todo(store))) {
        runtime.apply(delta)
        const expected = fresh(kind, inputQuads(store), { ...opts, layers })
        const expectedText = fresh(kind, inputQuads(store), { modality: MOD.Text, prefer, name: 'text' })
        expect(toHTML(screen.index, page), name).toBe(toHTML(expected.index, page))
        expect(toText(text.index, page), name).toBe(toText(expectedText.index, page))
        expected.dispose()
        expectedText.dispose()
      }
    }, 120_000)
  }

  it('re-renders only what changed', () => {
    const { store, runtime, screen } = setup('oxigraph', { prefer: 'sparql' }, 200)
    const t = todo(store)
    const before = { ...screen.engine.stats }
    // Data-item changes reach only the item's rendering (it follows c:of); the
    // item instance itself is unchanged, so its style hooks do not re-run.
    runtime.apply(t.set('t7', 'done', true))
    expect(screen.engine.stats.ruleRuns - before.ruleRuns).toBe(1)
    const mid = { ...screen.engine.stats }
    // A label change re-runs the item's rendering and its member-wise list evaluation, which
    // reads the label (c:labelProperty) for a sortable list's drag name (sem:memberWatchesVia).
    runtime.apply(t.set('t7', NS.rdfs + 'label', 'x'))
    expect(screen.engine.stats.ruleRuns - mid.ruleRuns).toBe(2)
    // A sort-key change re-places that one item (its member-wise list evaluation
    // reads the key). The item's rendering reads its data item's predicates as the
    // list names them (c:labelProperty ...), not the key, so it does not re-run (#153).
    const reorder = { ...screen.engine.stats }
    const added = screen.engine.stats.derivedAdded
    runtime.apply(t.set('t7', 'priority', 1000))
    expect(screen.engine.stats.ruleRuns - reorder.ruleRuns).toBe(1)
    expect(screen.engine.stats.derivedAdded - added).toBeLessThanOrEqual(2)
  })

  it('re-renders only what changed, exactly: a sort-key change re-runs nothing that does not read it', () => {
    const { store, runtime, screen } = setup('oxigraph', { prefer: 'sparql', exactDependencies: true }, 200)
    const t = todo(store)
    const ran = (change: Delta) => {
      const before = screen.engine.stats.ruleRuns
      runtime.apply(change)
      return screen.engine.stats.ruleRuns - before
    }
    // The item's rendering for done; for a label, it and the member-wise list (a label with one value
    // is nothing for the viewer's terms to pick: l10n:Terms hears texts with two values or more, #589).
    expect(ran(t.set('t7', 'done', true))).toBe(1)
    expect(ran(t.set('t7', NS.rdfs + 'label', 'x'))).toBe(2)
    // The item's rendering never reads ex:priority (its patterns say so): only the list, which places the item by it.
    expect(ran(t.set('t7', 'priority', 1000))).toBe(1)
    // A block's handle is named by its type: a label reaches it through a class of its block. The block templates
    // hold two paragraphs: their handles and the dnd:Handle reading each one's name, and the viewer's terms.
    const f = store.factory
    const label = f.quad(f.namedNode(NS.blk + 'Paragraph'), f.namedNode(NS.rdfs + 'label'), f.literal('Para', 'en'))
    expect(ran({ add: [label], remove: [] })).toBe(5)
  })
})

describe('reconfiguration and layers', () => {
  it('toggles the debug layer and provenance attributes', () => {
    const { screen } = setup('oxigraph', { provenance: true })
    expect(toHTML(screen.index, page)).not.toContain('data-sem-rule')
    screen.engine.reconfigure({ layers: new Set(ALL_LAYERS) })
    expect(toHTML(screen.index, page)).toContain(`data-sem-rule="${NS.c}ButtonOnScreen-sparql"`)
    screen.engine.reconfigure({ layers: new Set(SCREEN_LAYERS) })
    expect(toHTML(screen.index, page)).not.toContain('data-sem-rule')
  })

  it('toggles layers incrementally with the same result as projecting from scratch', () => {
    const extra = (layers: string[]) => fresh('oxigraph', inputQuads(store), { modality: MOD.Screen, layers, provenance: true })
    const { store, screen } = setup('oxigraph', { provenance: true, layers: ALL_LAYERS })
    for (const layers of [SCREEN_LAYERS, [STY.Layer], [], ALL_LAYERS, [A11Y.Layer, SEM.DebugLayer]]) {
      screen.engine.reconfigure({ layers: new Set(layers) })
      expect(toHTML(screen.index, page), layers.join(' ')).toBe(toHTML(extra(layers).index, page))
    }
  })

  it('switches modality in place', () => {
    const { screen } = setup('oxigraph')
    screen.engine.reconfigure({ modality: MOD.Text })
    expect(toText(screen.index, page).split('\n')[1]).toBe('New todo: [_]')
    expect(toHTML(screen.index, page)).not.toContain('<button')
    screen.engine.reconfigure({ modality: MOD.Screen })
    expect(toHTML(screen.index, page)).toContain('<button')
  })

  it('records PROV-O provenance for every derived node', () => {
    const { store, screen } = setup('oxigraph', { provenance: true })
    const f = store.factory
    const one = (s: string, p: string) => store.match(f.namedNode(s), f.namedNode(p), null, screen.engine.graph).map((q) => q.object.value)
    const item = `${EX}todos/~i-${encodeURIComponent(EX + 't2')}`
    // The label element was generated by the item rule's activity (text nodes are covered by it)...
    expect(one(item + '/~label-text', NS.prov + 'wasGeneratedBy')).toEqual([])
    const [activity] = one(item + '/~label', NS.prov + 'wasGeneratedBy')
    expect(activity).toBe(item + '/~prov-ListItemOnScreen-sparql')
    const [association] = one(activity!, NS.prov + 'qualifiedAssociation')
    expect(one(association!, NS.prov + 'hadPlan')).toEqual([NS.c + 'ListItemOnScreen-sparql'])
    expect(one(activity!, NS.prov + 'wasAssociatedWith')).toEqual([screen.engine.agent.value])
    // ...which used the item instance and, through sem:follows c:of, the data item.
    expect(one(activity!, NS.prov + 'used').sort()).toEqual([EX + 't2', item].sort())
    // The item instance itself was generated by the list's evaluation for that item; its root was decorated by the style layer.
    expect(one(item, NS.prov + 'wasGeneratedBy')).toEqual([`${EX}todos/~prov-ListMembers-sparql-${encodeURIComponent(EX + 't2')}`])
    expect(one(item + '/~root', NS.prov + 'wasInfluencedBy')).toEqual([item + '/~prov-HookAttributes-sparql'])
  })

  it('explains where a node came from', () => {
    const { screen } = setup('oxigraph')
    expect(screen.engine.explain(EX + 'add/~label')).toEqual({ rule: NS.c + 'ButtonOnScreen-sparql', focus: EX + 'add' })
  })

  it('reference-counts triples asserted by more than one rule', () => {
    // A third-party layer that also asserts the input's type attribute.
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> . @prefix mod: <${NS.mod}> .
      <urn:x:Dup> a sem:Rule ; sem:targets c:TextField ; sem:modality mod:Screen ; sem:stratum 5 ; sem:layer <urn:x:Layer> ;
        sem:construct """CONSTRUCT { ?i rdfhtml:type "text" } WHERE { $this a c:TextField . BIND(IRI(CONCAT(STR($this), "/~input")) AS ?i) }""" .`
    const { screen } = setup('oxigraph', { layers: [...SCREEN_LAYERS, 'urn:x:Layer'] }, 3, [extra])
    expect(toHTML(screen.index, page)).toContain('type="text"')
    screen.engine.reconfigure({ layers: new Set(SCREEN_LAYERS) })
    expect(toHTML(screen.index, page)).toContain('type="text"')
  })

  it('rejects rules that invalidate an earlier stratum', () => {
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
      <urn:x:Bad> a sem:Rule ; sem:targets c:Button ; sem:stratum 50 ;
        sem:construct """CONSTRUCT { ?x a c:Button ; c:label "spawned" } WHERE { $this a c:Button . BIND(IRI(CONCAT(STR($this), "/~spawn")) AS ?x) }""" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    expect(() => new Runtime(store).project({ modality: MOD.Screen })).toThrow(/Stratification violation.*sem:inputOnly/)
  })

  it('sem:watches narrows changes through sem:follows too (#54; docs/COMPONENTS.md)', () => {
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix ex: <urn:w:> .
      <urn:w:Rule> a sem:Rule ; sem:targets ex:Shown ; sem:stratum 1 ; sem:follows ex:of ; sem:watches ex:of , ex:note ;
        sem:construct """CONSTRUCT { $this <urn:w:seen> ?n } WHERE { $this <urn:w:of> ?d . ?d <urn:w:note> ?n }""" .
      ex:a a ex:Shown ; ex:of ex:d . ex:d ex:note "one" ; ex:other "x" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen })
    const f = store.factory
    const runs = () => screen.engine.stats.byRule.get('urn:w:Rule')?.runs ?? 0
    const seen = () => store.match(f.namedNode('urn:w:a'), f.namedNode('urn:w:seen'), null).map((q) => q.object.value)
    expect(seen()).toEqual(['one'])
    const before = runs()
    // A watched predicate of the followed node re-runs it...
    runtime.apply({ remove: store.match(f.namedNode('urn:w:d'), f.namedNode('urn:w:note'), null), add: [f.quad(f.namedNode('urn:w:d'), f.namedNode('urn:w:note'), f.literal('two'))] })
    expect(seen()).toEqual(['two'])
    expect(runs()).toBe(before + 1)
    // ...an unwatched one does not.
    runtime.apply({ remove: [], add: [f.quad(f.namedNode('urn:w:d'), f.namedNode('urn:w:other'), f.literal('y'))] })
    expect(runs()).toBe(before + 1)
  })

  it('a SPARQL rule without sem:watches watches the predicates its query names (#153)', () => {
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix ex: <urn:w:> .
      <urn:w:Named> a sem:Rule ; sem:targets ex:Shown ; sem:stratum 1 ; sem:follows ex:of ;
        sem:construct """CONSTRUCT { $this <urn:w:seen> ?n } WHERE { $this <urn:w:of> ?d . ?d <urn:w:note> ?n }""" .
      <urn:w:Any> a sem:Rule ; sem:targets ex:Shown ; sem:stratum 1 ;
        sem:construct """CONSTRUCT { $this <urn:w:has> ?p } WHERE { $this ?p ?o FILTER(?p = <urn:w:own>) }""" .
      ex:a a ex:Shown ; ex:of ex:d ; ex:own "x" . ex:d ex:note "one" ; ex:other "x" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen })
    const f = store.factory
    const nn = (s: string) => f.namedNode('urn:w:' + s)
    const runs = (rule: string) => screen.engine.stats.byRule.get('urn:w:' + rule)?.runs ?? 0
    const seen = () => store.match(nn('a'), nn('seen'), null).map((q) => q.object.value)
    const set = (s: string, p: string, v: string) => runtime.apply({ remove: store.match(nn(s), nn(p), null), add: [f.quad(nn(s), nn(p), f.literal(v))] })
    expect(seen()).toEqual(['one'])
    const named = runs('Named')
    // A predicate the query names, on the followed node, re-runs it...
    set('d', 'note', 'two')
    expect(seen()).toEqual(['two'])
    expect(runs('Named')).toBe(named + 1)
    // ...others do not: on the followed node, or on the focus itself.
    set('d', 'other', 'y')
    const any = runs('Any')
    set('a', 'own', 'y')
    expect(runs('Named')).toBe(named + 1)
    // A rule whose query takes any predicate of its focus re-runs for any of them.
    expect(runs('Any')).toBe(any + 1)
  })

  it('a SPARQL rule whose predicate its focus names watches that predicate of the node it follows (#153)', () => {
    // Two fields over one node, as a form's are: each reads only the property it names there.
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix ex: <urn:w:> .
      <urn:w:Field> a sem:Rule ; sem:targets ex:Field ; sem:stratum 1 ; sem:follows ex:controls ;
        sem:construct """CONSTRUCT { $this <urn:w:shows> ?v } WHERE {
          $this <urn:w:controls> ?target . OPTIONAL { $this <urn:w:property> ?p0 }
          BIND(COALESCE(?p0, <urn:w:own>) AS ?p) BIND(COALESCE(?target, $this) AS ?node)
          OPTIONAL { ?node ?p ?v } }""" .
      ex:a a ex:Field ; ex:controls ex:form ; ex:property ex:one .
      ex:b a ex:Field ; ex:controls ex:form ; ex:property ex:two .
      ex:form ex:one "1" ; ex:two "2" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen })
    const f = store.factory
    const nn = (s: string) => f.namedNode('urn:w:' + s)
    expect(loadRules(store).find((r) => r.iri === 'urn:w:Field')!.watchesVia).toEqual([['?urn:w:controls', 'urn:w:property']])
    const runs = () => screen.engine.stats.byRule.get('urn:w:Field')?.runs ?? 0
    const shows = (s: string) => store.match(nn(s), nn('shows'), null).map((q) => q.object.value)
    const set = (s: string, p: string, v: string) => runtime.apply({ remove: store.match(nn(s), nn(p), null), add: [f.quad(nn(s), nn(p), f.literal(v))] })
    expect([shows('a'), shows('b')]).toEqual([['1'], ['2']])
    const before = runs()
    // The property one field names re-runs that field only...
    set('form', 'one', '1!')
    expect([shows('a'), shows('b')]).toEqual([['1!'], ['2']])
    expect(runs()).toBe(before + 1)
    // ...a property neither names re-runs neither...
    set('form', 'three', '3')
    expect(runs()).toBe(before + 1)
    // ...and a field that names another property reads that one from then on.
    runtime.apply({ remove: store.match(nn('b'), nn('property'), null), add: [f.quad(nn('b'), nn('property'), nn('three'))] })
    expect(shows('b')).toEqual(['3'])
    const after = runs()
    set('form', 'three', '3!')
    expect(shows('b')).toEqual(['3!'])
    expect(runs()).toBe(after + 1)
  })

  for (const kind of ['wat', 'oxigraph'] as StoreKind[]) {
    it(`a path through a many-valued step is walked from both ends, its counts kept exact (${kind}, #651)`, () => {
      // The predicate a holder reads on the node it follows is named by one of its many parts (more than
      // a step walked from the focus takes), and read only while the holder has ex:has: a path
      // [?controls, ?has, many, property]. The engine counts a node's values along a step once and keeps
      // the counts by every change, including a count first read while a delta that changes it is heard.
      const parts = Array.from({ length: 10 }, (_, i) => `ex:a ex:many ex:m${i} .`).join(' ')
      const extra = `
        @prefix sem: <${NS.sem}> . @prefix ex: <urn:w:> .
        <urn:w:Holder> a sem:Rule ; sem:targets ex:Holder ; sem:stratum 1 ; sem:follows ex:controls, ex:many ;
          sem:construct """CONSTRUCT { $this <urn:w:shows> ?v } WHERE {
            $this <urn:w:has> ?h ; <urn:w:many> ?m ; <urn:w:controls> ?target . ?m <urn:w:property> ?p . ?target ?p ?v }""" .
        ex:a a ex:Holder ; ex:has ex:h1 ; ex:controls ex:form . ${parts}
        ex:m0 ex:property ex:one .
        ex:form ex:one "1" ; ex:two "2" .`
      const store = loadStore(kind, todoApp(1), extra)
      const runtime = new Runtime(store)
      const screen = runtime.project({ modality: MOD.Screen })
      const f = store.factory
      const nn = (s: string) => f.namedNode('urn:w:' + s)
      expect(loadRules(store).find((r) => r.iri === 'urn:w:Holder')!.watchesVia).toEqual([['?urn:w:controls', '?urn:w:has', 'urn:w:many', 'urn:w:property']])
      const runs = () => screen.engine.stats.byRule.get('urn:w:Holder')?.runs ?? 0
      const shows = () => store.match(nn('a'), nn('shows'), null).map((q) => q.object.value)
      const set = (p: string, v: string) => runtime.apply({ remove: store.match(nn('form'), nn(p), null), add: [f.quad(nn('form'), nn(p), f.literal(v))] })
      const has = (h: string, on: boolean) => runtime.apply(on ? { remove: [], add: [f.quad(nn('a'), nn('has'), nn(h))] } : { remove: store.match(nn('a'), nn('has'), nn(h)), add: [] })
      expect(shows()).toEqual(['1'])
      // The holder's count of ex:has is first read while this change, which adds one, is heard.
      runtime.apply({ remove: store.match(nn('form'), nn('one'), null), add: [f.quad(nn('form'), nn('one'), f.literal('x')), f.quad(nn('a'), nn('has'), nn('h2'))] })
      expect(shows()).toEqual(['x'])
      has('h1', false)
      has('h2', false)
      expect(shows()).toEqual([])
      // Without ex:has the holder reads nothing on the form: no change there re-runs it.
      let before = runs()
      set('one', 'y')
      set('two', '2!')
      expect(runs()).toBe(before)
      has('h3', true)
      expect(shows()).toEqual(['y'])
      // With it, the property its part names re-runs it, and another does not.
      before = runs()
      set('one', 'z')
      expect(shows()).toEqual(['z'])
      expect(runs()).toBe(before + 1)
      set('two', '2!!')
      expect(runs()).toBe(before + 1)
      // A part that names another property: the holder reads that one too.
      runtime.apply({ remove: [], add: [f.quad(nn('m9'), nn('property'), nn('two'))] })
      expect(shows().sort()).toEqual(['2!!', 'z'])
      before = runs()
      set('two', '2?')
      expect(runs()).toBe(before + 1)
    })
  }

  it('a function rule that follows a node is re-run there by what it read, traced (#237)', () => {
    // Two twins of one field: one reads the followed node through the context, the other untraced
    // (each writes under its focus, so neither re-runs the other).
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix ex: <urn:w:> .
      <urn:w:Traced> a sem:Rule ; sem:targets ex:Field ; sem:stratum 1 ; sem:follows ex:controls ; sem:function "w-traced" .
      <urn:w:Untraced> a sem:Rule ; sem:targets ex:Field ; sem:stratum 1 ; sem:follows ex:controls ; sem:function "w-untraced" .
      ex:a a ex:Field ; ex:controls ex:form ; ex:property ex:one .
      ex:form ex:one "1" ; ex:two "2" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    const f = store.factory
    const nn = (s: string) => f.namedNode('urn:w:' + s)
    const shows = (into: string): FnRule => (ctx, focus) => {
      const read = () => {
        const node = ctx.object(focus, nn('controls'))
        const p = ctx.object(focus, nn('property'))
        return node && p ? ctx.objects(node, p) : []
      }
      const values = into === 'shows' ? read() : ctx.untraced(read)
      return values.map((v) => f.quad(f.namedNode(focus.value + '/~' + into), nn(into), v))
    }
    const runtime = new Runtime(store)
    const screen = runtime.project({ modality: MOD.Screen, functions: { 'w-traced': shows('shows'), 'w-untraced': shows('sees') } })
    const runs = (rule: string) => screen.engine.stats.byRule.get('urn:w:' + rule)?.runs ?? 0
    const out = (p: string) => store.match(nn('a/~' + p), nn(p), null).map((q) => q.object.value)
    const set = (s: string, p: string, v: string) => runtime.apply({ remove: store.match(nn(s), nn(p), null), add: [f.quad(nn(s), nn(p), f.literal(v))] })
    expect([out('shows'), out('sees')]).toEqual([['1'], ['1']])
    const [traced, untraced] = [runs('Traced'), runs('Untraced')]
    // A predicate it did not read on the followed node re-runs only the twin that read untraced...
    set('form', 'two', '2!')
    expect([runs('Traced'), runs('Untraced')]).toEqual([traced, untraced + 1])
    // ...one it read re-runs both...
    set('form', 'one', '1!')
    expect([out('shows'), out('sees')]).toEqual([['1!'], ['1!']])
    expect([runs('Traced'), runs('Untraced')]).toEqual([traced + 1, untraced + 2])
    // ...and naming another property on the focus moves its reads there.
    runtime.apply({ remove: store.match(nn('a'), nn('property'), null), add: [f.quad(nn('a'), nn('property'), nn('two'))] })
    expect(out('shows')).toEqual(['2!'])
    set('form', 'one', '1!!')
    expect(runs('Traced')).toBe(traced + 2)
    set('form', 'two', '2!!')
    expect(out('shows')).toEqual(['2!!'])
    expect(runs('Traced')).toBe(traced + 3)
  })

  it('refuses blank nodes in rule output', () => {
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
      <urn:x:Blank> a sem:Rule ; sem:targets c:Button ; sem:stratum 1 ;
        sem:construct """CONSTRUCT { $this sem:note [ sem:x 1 ] } WHERE { $this a c:Button }""" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    expect(() => new Runtime(store).project({ modality: MOD.Screen })).toThrow(/blank node/)
  })

  it('lets a rule point at a blank node the data has (as an object), not mint one', () => {
    const extra = `
      @prefix sem: <${NS.sem}> . @prefix c: <${NS.c}> .
      <urn:x:held> sem:note [ sem:x 1 ] .
      <urn:x:Names> a sem:Rule ; sem:targets c:Button ; sem:stratum 1 ;
        sem:construct """CONSTRUCT { $this sem:names ?b } WHERE { $this a c:Button . <urn:x:held> sem:note ?b }""" .`
    const store = loadStore('oxigraph', todoApp(1), extra)
    expect(() => new Runtime(store).project({ modality: MOD.Screen })).not.toThrow()
    const named = store.match(null, store.factory.namedNode(NS.sem + 'names'), null)
    expect(named.length).toBeGreaterThan(0)
    expect(named.every((q) => q.object.termType === 'BlankNode')).toBe(true)
  })

  it('treats the debug layer as optional', () => {
    const { screen } = setup('oxigraph', { layers: [SEM.DebugLayer] })
    expect(toHTML(screen.index, page)).not.toContain('data-sem-c')
  })
})

describe('bulk attributability', () => {
  // Foci that are minted IRIs themselves (a block's handle, <container>/~handle-<block>), with a subject minted
  // from a minted node, and a focus nested under another in one batch, which also writes about that one (#310).
  const nested = `
      @prefix sem: <${NS.sem}> . @prefix x: <urn:n:> .
      <urn:n:Rule> a sem:Rule ; sem:targets x:Part ; sem:stratum 1 ;
        sem:construct """CONSTRUCT { $this <urn:n:name> ?name . ?root <urn:n:of> $this . ?deep <urn:n:under> ?root . ?inner <urn:n:from> $this } WHERE {
          $this <urn:n:label> ?name .
          OPTIONAL { $this <urn:n:holds> ?held }
          BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root)
          BIND(IRI(CONCAT(STR(?root), "/~deep")) AS ?deep)
          BIND(IF(BOUND(?held), IRI(CONCAT(STR($this), "/~inner")), ?none) AS ?inner)
        }""" .
      <urn:n:doc/~a> a x:Part ; x:label "a" . <urn:n:doc/~b> a x:Part ; x:label "b" .
      <urn:n:t> a x:Part ; x:label "t" ; x:holds true . <urn:n:t/~inner> a x:Part ; x:label "inner" .`
  it.each(['oxigraph', 'wat'] as const)('gives every focus what it derived, whatever its IRI, in %s', (kind) => {
    const project = (bulkThreshold: number) => {
      const store = loadStore(kind, todoApp(1), nested)
      const runtime = new Runtime(store)
      const screen = runtime.project({ modality: MOD.Screen, prefer: 'sparql', bulkThreshold })
      const out = () =>
        store
          .match(null, null, null, screen.engine.graph)
          .filter((q) => q.predicate.value.startsWith('urn:n:'))
          .map((q) => `${q.subject.value} ${q.predicate.value} ${q.object.value}`)
          .sort()
      return { store, runtime, screen, out }
    }
    const bulk = project(2)
    const single = project(Infinity)
    expect(bulk.screen.engine.stats.bulkQueries).toBeGreaterThan(0)
    expect(single.out()).toContain('urn:n:doc/~a urn:n:name a')
    expect(single.out()).toContain('urn:n:doc/~a/~root/~deep urn:n:under urn:n:doc/~a/~root')
    expect(bulk.out()).toEqual(single.out())
    // What the outer focus wrote about the inner one goes with the outer focus's own next evaluation.
    for (const h of [bulk, single]) {
      const f = h.store.factory
      h.runtime.apply({ remove: h.store.match(f.namedNode('urn:n:t'), f.namedNode('urn:n:holds'), null), add: [] })
    }
    expect(single.out()).not.toContain('urn:n:t/~inner urn:n:from urn:n:t')
    expect(bulk.out()).toEqual(single.out())
  })

  it('evaluates per focus any SPARQL rule whose template writes about nodes not minted from the focus', async () => {
    const { attributable } = await import('../src/engine/rules.ts')
    expect(attributable('CONSTRUCT { ?root sem:renders $this . ?a ord:immediatelyPrecedes ?b } WHERE { BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root) }')).toBe(false)
    expect(
      attributable(
        'CONSTRUCT { ?root sem:renders $this ; rdfhtml:hasChild ?icon . ?icon rdfhtml:data "a. b" } WHERE { BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root) BIND(IF(BOUND(?x), IRI(CONCAT(STR(?root), "-icon")), ?none) AS ?icon) }',
      ),
    ).toBe(true)
    // A branch that is a node from the data (a zone another focus minted, #304) is not minted from the focus.
    const zones = (pick: string) =>
      `CONSTRUCT { ?zone rdfhtml:attribute ?attr } WHERE { OPTIONAL { $this dnd:zone ?declared } BIND(IF(BOUND(?declared), ${pick}, IRI(CONCAT(STR($this), "/~root"))) AS ?zone) BIND(IRI(CONCAT(STR(?zone), "-a")) AS ?attr) }`
    expect(attributable(zones('?declared'))).toBe(false)
    expect(attributable(zones('?none'))).toBe(true)
    // Quotes inside a single-quoted string do not hide the rest of the query.
    expect(attributable(`CONSTRUCT { ?root a rdfhtml:Div } WHERE { FILTER(?x != '"') BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root) }`)).toBe(true)
  })
})
