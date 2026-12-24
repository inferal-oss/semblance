// What runs in the inspected page: the panel sends this function's source there and evaluates it.
//
// So it refers to nothing outside itself (types aside), and answers only in JSON. It reads the
// registry (src/devtools.ts), keeps the latest turns of each app, and writes nothing into any graph.
import type { InspectedApp } from '../../../src/devtools.ts'
import type { Quad } from '@rdfjs/types'
import type { Turn } from '../../../src/behaviour/events.ts'

export interface AppInfo {
  id: number
  root: string
  /** Goes up when the page was patched: the components may differ from the last tree. */
  revision: number
  /** Whether its version of Semblance reports interactions (EventBus.onTurn). */
  interactions: boolean
}
/** A term as JSON. */
export interface TermRecord {
  value: string
  kind: 'iri' | 'blank' | 'literal'
  language?: string
  datatype?: string
  /** The members, when it is an rdf:List (its first ones). */
  list?: TermRecord[]
}
export interface TripleRecord {
  subject: TermRecord
  predicate: TermRecord
  object: TermRecord
}
export interface ChangeRecord extends TripleRecord {
  added: boolean
}
export interface TurnRecord extends Omit<Turn, 'delta'> {
  /** How many triples it added and removed, and the first of them. */
  added: number
  removed: number
  changes: ChangeRecord[]
  app: number
  sequence: number
  at: number
}
export interface Poll {
  /** This page load: another value means everything known is of an earlier page. */
  session: string
  protocol: number
  apps: AppInfo[]
  turns: TurnRecord[]
  /** Whether a component is being picked on the page, and the last one picked (n counts them). */
  picking: boolean
  picked?: { app: number; iri: string; n: number }
}
export interface ComponentNode {
  iri: string
  /** The class it is of, and its label, when the graph says. */
  type?: string
  label?: string
  /** The index of its parent in the list; the first has none. */
  parent?: number
}
export interface Statement extends TermRecord {
  predicate: string
}
/** What a component rendered, and the rules that did it. */
export interface Rendered {
  /** Its elements, those of the components inside it as comments. */
  html: string
  /** The RDF/HTML of its own nodes. */
  triples: TripleRecord[]
  /** Absent when the page's version of Semblance cannot say (Engine.madeBy). */
  rules?: { rule: string; layer?: string; kind: string; triples: number }[]
}
export type QueryResult = { rows: Record<string, TermRecord>[] } | { boolean: boolean } | { triples: TripleRecord[] } | { error: string }
export interface Vocabulary {
  prefixes: [prefix: string, namespace: string][]
  terms: { iri: string; type: string; label?: string }[]
}
export interface Figures {
  store: string
  triples?: number
  derived: number
  elements: number
  wasmBytes?: number
  heapBytes?: number
  ruleRuns: number
  /** The rules that took the longest, those first. */
  rules: { rule: string; runs: number; ms: number }[]
  /** Absent when the page's version of Semblance cannot say (Engine.layers). */
  layers?: { iri: string; label: string; on: boolean }[]
}
export interface FindingRecord {
  category: string
  reason: string
  path: string
  elements: number
  near?: string
  allowed?: string
}
export interface Survey {
  state: 'asked' | 'done' | 'unavailable'
  findings: FindingRecord[]
}
export interface Agent {
  version: string
  poll(after: number): Poll
  tree(app: number): ComponentNode[]
  describe(app: number, iri: string): Statement[]
  /** The component an element belongs to (DevTools' $0). */
  locate(el: unknown): { app: number; iri: string } | null
  /** The element a component renders (for DevTools' inspect). */
  element(app: number, iri: string): Element | undefined
  /** Outline a component on the page, or nothing: drawn beside the page, not in its graph. */
  highlight(app: number, iri?: string): void
  /** Let the person pick a component on the page (or stop): the next poll says which. */
  pick(on: boolean): void
  rendered(app: number, iri: string): Rendered | null
  /** Run a query over the app's graph, what its rules derived and its views hold included. Reads only. */
  query(app: number, text: string, construct: boolean): QueryResult
  vocabulary(app: number): Vocabulary
  figures(app: number): Figures | null
  /** Turn a layer of rules on or off. */
  layer(app: number, iri: string, on: boolean): void
  /** What the page shows that Semblance did not make: asked (again) with `anew`, answered by a later call. */
  survey(app: number, anew: boolean): Survey
  /** The element of a finding of the last survey. */
  finding(app: number, index: number): Element | undefined
  /** Outline a finding, as highlight does a component. */
  outlineFinding(app: number, index: number): void
}

/** Raised with every change of the agent, so a page holding an older one gets this one. */
export const AGENT_VERSION = '3'

export function agent(version: string): Agent | null {
  type Registry = { protocol: number; apps: Map<number, InspectedApp>; agent?: Agent & { stop(): void } }
  const registry = (globalThis as Record<symbol, unknown>)[Symbol.for('semblance.devtools')] as Registry | undefined
  if (!registry) return null
  if (registry.agent?.version === version) return registry.agent
  registry.agent?.stop()

  const KEPT = 500
  const CHANGES = 60
  const LISTED = 30
  /** Without a question from the panel for this long, it is gone: the page is left as it was (ms). */
  const LEASE = 3000
  const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
  const TYPE = RDF + 'type'
  const LABELS = ['https://semblance.dev/ns/component#label', 'http://www.w3.org/2000/01/rdf-schema#label']
  const session = Date.now().toString(36) + Math.random().toString(36).slice(2)
  const watched = new Map<number, { app: InspectedApp; revision: number; stop: () => void }>()
  const turns: TurnRecord[] = []
  let sequence = 0
  let polled = Date.now()
  let picking = false
  let picked: Poll['picked']
  const surveys = new Map<number, Survey & { elements: Element[] }>()

  const record = (o: Quad['object'] | Quad['subject']): TermRecord =>
    o.termType === 'Literal' ? { value: o.value, kind: 'literal', language: o.language || undefined, datatype: o.datatype.value } : { value: o.value, kind: o.termType === 'NamedNode' ? 'iri' : 'blank' }
  const triple = (q: Quad): TripleRecord => ({ subject: record(q.subject), predicate: record(q.predicate as Quad['subject']), object: record(q.object) })

  /** Follow the apps that came, let go of those that went. */
  const watch = () => {
    for (const [id, w] of watched) if (registry.apps.get(id) !== w.app) w.stop(), watched.delete(id)
    for (const [id, app] of registry.apps) {
      if (watched.has(id)) continue
      // An app found by the debugger may be of a version that has no onTurn.
      const offTurn = app.bus.onTurn?.((t) => {
        const { delta, ...said } = t
        const changes = [...delta.remove.map((q) => ({ ...triple(q), added: false })), ...delta.add.map((q) => ({ ...triple(q), added: true }))]
        turns.push({ ...said, added: delta.add.length, removed: delta.remove.length, changes: changes.slice(0, CHANGES), app: id, sequence: ++sequence, at: Date.now() })
        if (turns.length > KEPT) turns.splice(0, turns.length - KEPT)
      })
      const w = { app, revision: 0, stop: () => {} }
      const offPatch = app.renderer.onPatched(() => void w.revision++)
      w.stop = () => (offTurn?.(), offPatch())
      watched.set(id, w)
    }
  }
  const values = (app: InspectedApp, iri: string, predicate: string) => {
    const f = app.runtime.store.factory
    return app.runtime.store.match(f.namedNode(iri), f.namedNode(predicate), null, f.defaultGraph()).map((q) => q.object)
  }
  /** The component whose root an element is, if it is one's. */
  const componentAt = (app: InspectedApp, el: Element) => {
    const key = app.renderer.keyOf(el)
    return key === undefined ? undefined : app.projection.index.focusOf(key)
  }
  const elementOf = (id: number, iri: string): Element | undefined => {
    const app = registry.apps.get(id)
    const key = app?.projection.index.rootOf(iri)
    const node = key === undefined ? undefined : app!.renderer.nodeOf(key)
    return node?.nodeType === 1 ? (node as Element) : undefined
  }

  const short = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1) || iri
  const labelOf = (app: InspectedApp, iri: string) => LABELS.flatMap((p) => values(app, iri, p))[0]?.value ?? short(iri)
  const nameOf = (id: number, iri: string) => {
    const app = registry.apps.get(id)
    const type = app && values(app, iri, TYPE).find((t) => t.termType === 'NamedNode')?.value
    return (type ? short(type) + ' ' : '') + short(iri)
  }
  const locate = (el: unknown) => {
    for (let n = el as Node | null; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) {
      if (n.nodeType !== 1) continue
      for (const [id, app] of registry.apps) {
        const iri = componentAt(app, n as Element)
        if (iri !== undefined) return { app: id, iri }
      }
    }
    return null
  }

  // The outline: drawn beside the page, not in its graph. While there is one it is placed anew every
  // frame, so it stays on its component as the page scrolls, resizes, moves it or renders it again.
  let outline: HTMLElement | undefined
  let target: { element: () => Element | undefined; name: string } | undefined
  let frame: number | undefined
  const place = () => {
    const el = target?.element()
    if (!target || !el?.isConnected || Date.now() - polled > LEASE) return outline?.remove()
    let r = el.getBoundingClientRect()
    if (!r.width && !r.height) {
      // No box of its own (display: contents): that of what is in it.
      const range = el.ownerDocument.createRange?.()
      range?.selectNodeContents(el)
      r = range?.getBoundingClientRect?.() ?? r
    }
    if (!outline) {
      outline = el.ownerDocument.createElement('div')
      outline.setAttribute('aria-hidden', 'true')
      outline.append(el.ownerDocument.createElement('span'))
    }
    const label = outline.firstChild as HTMLElement
    const box = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid #7c6cff;background:#7c6cff22;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`
    if (outline.dataset.box !== box) outline.style.cssText = outline.dataset.box = box
    // Its name above it, or inside where there is no room.
    const tag = `position:absolute;left:-2px;${r.top < 24 ? 'top:0' : 'bottom:100%'};padding:2px 6px;background:#5b4be0;color:#fff;font:12px/16px system-ui,sans-serif;white-space:nowrap`
    if (label.dataset.box !== tag) label.style.cssText = label.dataset.box = tag
    if (label.textContent !== target.name) label.textContent = target.name
    if (!outline.isConnected) el.ownerDocument.documentElement.append(outline)
  }
  const follow = () => {
    if (!target || frame !== undefined) return
    frame = globalThis.requestAnimationFrame?.(() => {
      frame = undefined
      place()
      if (Date.now() - polled <= LEASE) follow()
      else it.pick(false)
    })
  }
  const point = (at: typeof target) => {
    target = at
    place()
    follow()
  }

  // Picking: the page gets none of the pointer's events meanwhile.
  const POINTER = ['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']
  const under = (e: Event) => locate(e.composedPath()[0])
  const onPointer = (e: Event) => {
    if (Date.now() - polled > LEASE) return it.pick(false)
    e.stopImmediatePropagation()
    if (e.type !== 'pointermove') e.preventDefault()
    const at = under(e)
    if (e.type === 'pointermove') return at ? it.highlight(at.app, at.iri) : point(undefined)
    if (e.type !== 'click' || !at) return
    it.pick(false)
    picked = { ...at, n: (picked?.n ?? 0) + 1 }
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopImmediatePropagation()
    it.pick(false)
  }

  const MARKUP = 20_000
  const TRIPLES = 400
  const ROWS = 10_000
  const VOID = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']

  const it: Agent & { stop(): void } = {
    version,
    poll(after) {
      polled = Date.now()
      follow()
      watch()
      return {
        picking,
        picked,
        session,
        protocol: registry.protocol,
        apps: [...watched].map(([id, w]) => ({ id, root: w.app.root, revision: w.revision, interactions: typeof w.app.bus.onTurn === 'function' })),
        turns: turns.filter((t) => t.sequence > after),
      }
    },
    tree(id) {
      const app = registry.apps.get(id)
      if (!app) return []
      const out: ComponentNode[] = []
      const visit = (el: Element, parent: number | undefined) => {
        const iri = componentAt(app, el)
        let at = parent
        if (iri !== undefined) {
          const type = values(app, iri, TYPE).find((t) => t.termType === 'NamedNode')?.value
          const label = LABELS.flatMap((p) => values(app, iri, p))[0]?.value
          at = out.push({ iri, type, label, parent }) - 1
        }
        for (const c of Array.from(el.children)) visit(c, at)
      }
      for (const c of Array.from(app.renderer.host.children)) visit(c, undefined)
      return out
    },
    describe(id, iri) {
      const app = registry.apps.get(id)
      if (!app) return []
      const f = app.runtime.store.factory
      return app.runtime.store.match(f.namedNode(iri), null, null, f.defaultGraph()).map((q) => {
        const list: TermRecord[] = []
        const step = (at: Quad['object'], p: string) => app.runtime.store.match(at as Quad['subject'], f.namedNode(RDF + p), null, f.defaultGraph())[0]?.object
        for (let at: Quad['object'] | undefined = q.object; at && at.termType !== 'Literal' && list.length < LISTED; at = step(at, 'rest')) {
          const first = step(at, 'first')
          if (!first) break
          list.push(record(first))
        }
        return { predicate: q.predicate.value, ...record(q.object), list: list.length ? list : undefined }
      })
    },
    locate,
    element: elementOf,
    highlight: (id, iri) => point(iri === undefined ? undefined : { element: () => elementOf(id, iri), name: nameOf(id, iri) }),
    pick(on) {
      if (on === picking) return
      picking = on
      for (const type of POINTER) (on ? addEventListener : removeEventListener)(type, onPointer as EventListener, true)
      ;(on ? addEventListener : removeEventListener)('keydown', onKey as EventListener, true)
      if (!on) point(undefined)
    },
    rendered(id, iri) {
      const app = registry.apps.get(id)
      const el = elementOf(id, iri)
      if (!app || !el) return null
      const out: string[] = []
      let length = 0
      const line = (depth: number, text: string) => {
        if (length < MARKUP) out.push('  '.repeat(depth) + text)
        length += text.length
      }
      const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
      const visit = (n: Node, depth: number) => {
        if (n.nodeType === 3) return n.nodeValue!.trim() ? line(depth, escape(n.nodeValue!.trim())) : undefined
        if (n.nodeType !== 1) return
        const e = n as Element
        const inner = e === el ? undefined : componentAt(app, e)
        if (inner !== undefined) return line(depth, `<!-- ${nameOf(id, inner)} -->`)
        const tag = e.tagName.toLowerCase()
        const attributes = Array.from(e.attributes, (a) => (a.value ? ` ${a.name}="${a.value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"` : ` ${a.name}`)).join('')
        const children = Array.from(e.childNodes)
        if (children.every((c) => c.nodeType === 3)) return line(depth, `<${tag}${attributes}>${escape(e.textContent ?? '')}${VOID.includes(tag) ? '' : `</${tag}>`}`)
        line(depth, `<${tag}${attributes}>`)
        for (const c of children) visit(c, depth + 1)
        line(depth, `</${tag}>`)
      }
      visit(el, 0)
      if (length >= MARKUP) out.push('…')
      // Its own nodes: from its root, along what was minted under it.
      const { store } = app.runtime
      const graph = app.projection.engine.graph
      const triples: TripleRecord[] = []
      const root = app.projection.index.rootOf(iri)
      const seen = new Set(root === undefined ? [] : [root])
      for (const node of seen) {
        if (triples.length >= TRIPLES) break
        for (const q of store.match(store.factory.namedNode(node), null, null, graph)) {
          triples.push(triple(q))
          if (q.object.termType === 'NamedNode' && q.object.value.startsWith(iri + '/~')) seen.add(q.object.value)
        }
      }
      const rules = app.projection.engine.madeBy?.(iri).map((m) => ({ rule: m.rule.iri, layer: m.rule.layer && labelOf(app, m.rule.layer), kind: m.rule.kind, triples: m.triples }))
      return { html: out.join('\n'), triples, rules }
    },
    query(id, text, construct) {
      const app = registry.apps.get(id)
      if (!app) return { error: 'The app is no longer on the page.' }
      const { store } = app.runtime
      const f = store.factory
      const graphs = [f.defaultGraph(), app.projection.engine.graph, f.namedNode('urn:semblance:views')]
      try {
        if (construct) return { triples: store.construct(text, graphs).slice(0, ROWS).map(triple) }
        const answer = store.select(text, graphs) as unknown as Map<string, Quad['object']>[] | boolean
        if (typeof answer === 'boolean') return { boolean: answer }
        return { rows: answer.slice(0, ROWS).map((row) => Object.fromEntries([...row].map(([k, t]) => [k, record(t)]))) }
      } catch (e) {
        return { error: String((e as Error)?.message ?? e) }
      }
    },
    vocabulary(id) {
      const app = registry.apps.get(id)
      if (!app) return { prefixes: [], terms: [] }
      const { store } = app.runtime
      const f = store.factory
      const all = (p: string, o?: string) => store.match(null, f.namedNode(p), o === undefined ? null : f.namedNode(o), f.defaultGraph())
      const OWL = 'http://www.w3.org/2002/07/owl#'
      return {
        prefixes: all('http://www.w3.org/ns/shacl#prefix').flatMap((q) => {
          const ns = store.match(q.subject, f.namedNode('http://www.w3.org/ns/shacl#namespace'), null)[0]?.object.value
          return ns ? [[q.object.value, ns] as [string, string]] : []
        }),
        terms: [OWL + 'Class', OWL + 'ObjectProperty', OWL + 'DatatypeProperty', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#Property'].flatMap((type) =>
          all(TYPE, type)
            .filter((q) => q.subject.termType === 'NamedNode')
            .map((q) => ({ iri: q.subject.value, type, label: LABELS.flatMap((p) => values(app, q.subject.value, p))[0]?.value })),
        ),
      }
    },
    figures(id) {
      const app = registry.apps.get(id)
      if (!app) return null
      const { store } = app.runtime
      const { engine } = app.projection
      const layers = engine.layers?.()
      return {
        store: store.kind,
        triples: store.size?.(),
        derived: engine.stats.derivedAdded - engine.stats.derivedRemoved,
        elements: app.renderer.host.querySelectorAll('*').length,
        wasmBytes: store.memoryBytes?.(),
        heapBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize,
        ruleRuns: engine.stats.ruleRuns,
        rules: [...engine.stats.byRule]
          .map(([rule, r]) => ({ rule, runs: r.runs, ms: r.ms }))
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 50),
        layers: layers && [...layers].map(([iri, on]) => ({ iri, label: labelOf(app, iri), on })),
      }
    },
    layer(id, iri, on) {
      const app = registry.apps.get(id)
      const layers = app?.projection.engine.layers?.()
      if (!app || !layers?.has(iri) || layers.get(iri) === on) return
      app.projection.engine.reconfigure({ layers: new Set([...layers].flatMap(([l, was]) => ((l === iri ? on : was) ? [l] : []))) })
      app.flush()
    },
    survey(id, anew) {
      const app = registry.apps.get(id)
      if (!app?.survey) return { state: 'unavailable', findings: [] }
      if (anew || !surveys.has(id)) {
        const mine: Survey & { elements: Element[] } = { state: 'asked', findings: [], elements: [] }
        surveys.set(id, mine)
        app.survey().then(
          (found) => {
            for (const { element, ...said } of found) if (element !== outline) mine.findings.push(said), mine.elements.push(element)
            mine.state = 'done'
          },
          () => void (mine.state = 'unavailable'),
        )
      }
      const { state, findings } = surveys.get(id)!
      return { state, findings }
    },
    finding: (id, index) => surveys.get(id)?.elements[index],
    outlineFinding: (id, index) => point({ element: () => surveys.get(id)?.elements[index], name: surveys.get(id)?.findings[index]?.path ?? '' }),
    stop() {
      it.pick(false)
      for (const w of watched.values()) w.stop()
      watched.clear()
      target = undefined
      outline?.remove()
    },
  }
  registry.agent = it
  watch()
  return it
}
