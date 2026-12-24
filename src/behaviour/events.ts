import type { NamedNode, Quad, Quad_Graph, Term } from '@rdfjs/types'
import { BEH, EVENTS_GRAPH, KEY, LDES, MOD, NS, RDF_TYPE, RDFS_SUBCLASS, RETENTION_GRAPH, SEM, XSD_BOOLEAN, XSD_INTEGER } from '../ns.ts'
import { type Delta, MINT_SEPARATOR, owningFocus, parseDuration, quadKey, termKey } from '../rdf.ts'
import { prefixesFor } from '../prefixes.ts'
import { type DomRenderer, type ElementPlace, takeFocus } from '../render/dom.ts'
import { toHTML, toText } from '../render/serialize.ts'
import type { Projection, Runtime } from '../runtime.ts'
import { comboOf, mirrored, modifiersOf, navigate, normalizeShortcut, rightToLeft, rove, trapTab } from '../layers/keyboard.ts'
import { storeFailure } from '../store/types.ts'
import { reactions as builtinReactions } from './reactions.ts'
import { DragHost } from './drag.ts'
import { returnPlaces, tearGesture } from './tear.ts'
import { type Clock, systemClock } from './clock.ts'
import { before, componentsWithin, holderOf, holderText, placeSelection, rangeOf, regionOf, selectionIn, type TextPoint } from './text.ts'
import { deepActive, elementById, originOf } from '../web/builtins.ts'

const XSD_DATETIME = 'http://www.w3.org/2001/XMLSchema#dateTime'
/** Distinguishes event IRIs across page loads sharing a store snapshot. */
const RUN = Date.now().toString(36)
/** An undo among this many of the oldest undoable members in memory recalls more from storage. */
const UNDO_LOW_WATER = 16
/** How many offloaded members a recall for undo brings back. */
const RECALL_STEP = 64

/** How many clipboard documents keep a Text projection (textOf). */
const CLIPBOARD_TEXTS = 4

// Re-exported: persistence imports it from rdf.ts, so it does not import this module (which imports it back).
export { parseDuration }

export interface ReactionContext {
  runtime: Runtime
  event: NamedNode
  /** The component instance the event is addressed to. */
  target: NamedNode
  /** Match over input, events and the projection's derived graph. */
  match(s: Term | null, p: string | null, o: Term | null): Quad[]
  object(s: Term, p: string): Term | undefined
}

export type ReactionFn = (ctx: ReactionContext) => Delta

export interface EventDetail {
  /** The RDF/HTML node the interaction hit. */
  node?: string
  value?: string
  checked?: boolean
  /** Numeric details (beh:x, beh:y, beh:width, beh:height). */
  numbers?: Record<string, number>
  /** A text control's caret (selectionStart) after the interaction (beh:caret). */
  caret?: number
  /** The key combination of a key press, normalized as key:shortcut is ("tab", "mod+enter"; beh:key). */
  key?: string
  /** The character a key press types, when it types one ("A", "ж"; beh:text). */
  text?: string
  /** The modifier keys held during a pointer interaction, or the press that moved the focus ("shift", "mod+shift"; beh:modifiers). */
  modifiers?: string
  /** Further statements about the event, by predicate (a drop carries the drag's: what, from, where). */
  about?: [predicate: string, object: Term][]
}

export interface Handled {
  /** False when no reaction produced anything (the event was not recorded). */
  recorded: boolean
  event: NamedNode
  type: string
  target: NamedNode
  reactions: string[]
  delta: Delta
}

/** One event's turn, as an observer sees it (EventBus.onTurn): recorded or not. */
export interface Turn {
  type: string
  target: string
  /** Whether it became a member of the change log. */
  recorded: boolean
  /** Every reaction that was tried, in order, and what it asked for: none added or removed is one that did nothing. */
  tried: { reaction: string; added: number; removed: number; ms: number }[]
  /** The change that was applied. */
  added: number
  removed: number
  /** Rule evaluations it took, and how long the whole turn did. */
  runs: number
  ms: number
}

interface Reaction {
  iri: string
  when: string
  /** Every event class it answers (beh:when may be given more than once). */
  whens: string[]
  source?: string
  sourceClass?: string
  deletes?: string
  inserts?: string
  fn?: string
  /** sem:needsExtension: SPARQL extension groups its queries use; a store lacking one runs `fn`. */
  needs: string[]
  /** beh:undoable: its effect is recorded on the event's member, for undo. */
  undoable?: boolean
}

/**
 * Records relevant interactions as RDF events and applies the reactions that
 * match them. An event is addressed to the innermost component (walking up
 * from the DOM target) that has a reaction for its class; reactions are
 * evaluated against the state before the event and applied as one delta.
 *
 * Each event, with the size of the change it caused, becomes an immutable
 * member of the beh:ChangeLog LDES; members no retention policy of the
 * stream's view keeps any more (count or age) are retired.
 */
export class EventBus {
  readonly graph: NamedNode
  private sequence = 0
  /** How deep in emit() this bus is (an event raised while handling another). */
  private depth = 0
  private readonly graphs: Quad_Graph[]
  /** What time an event happens at (beh:at): the host's clock, which tests can move by hand. */
  readonly clock: Clock

  constructor(
    readonly runtime: Runtime,
    readonly projection: Projection,
    private readonly opts: { functions?: Record<string, ReactionFn>; prefer?: 'sparql' | 'function'; stream?: string; clock?: Clock } = {},
  ) {
    this.clock = opts.clock ?? systemClock()
    const f = runtime.store.factory
    this.graph = f.namedNode(EVENTS_GRAPH)
    // What reactions read: the input, the change log, what the projection derives, and retention's graph
    // (a window's members, a fragmented collection's nodes, docs/RETENTION.md §9).
    this.graphs = [f.defaultGraph(), this.graph, projection.engine.graph, f.namedNode(RETENTION_GRAPH)]
    // Reactions and the class hierarchy are read once and kept until the input changes
    // them (a reaction's triples, a type, a subclass link).
    runtime.onInput((graph, delta) => {
      if (graph !== undefined) return
      for (const q of [...delta.add, ...delta.remove]) {
        const p = q.predicate.value
        if (p.startsWith(NS.beh) || p === SEM.function || p === SEM.needsExtension || p === RDFS_SUBCLASS) this.cachedReactions = undefined
        if (p === RDF_TYPE || p === RDFS_SUBCLASS) this.classCache.clear()
      }
    })
    // Types the projection derives (minted components) change a node's classes too.
    projection.engine.onChange((delta) => {
      for (const q of [...delta.add, ...delta.remove]) if (q.predicate.value === RDF_TYPE) this.classCache.delete(q.subject.value)
    })
  }

  private cachedReactions?: Map<string, Reaction[]>
  private classCache = new Map<string, Set<string>>()

  private get f() {
    return this.runtime.store.factory
  }

  private match = (s: Term | null, p: string | null, o: Term | null): Quad[] =>
    this.graphs.flatMap((g) => this.runtime.store.match(s, p ? this.f.namedNode(p) : null, o, g))

  private value(s: Term, p: string): Term | undefined {
    return this.match(s, p, null)[0]?.object
  }

  /** Reactions by the event class they handle (cached; see the constructor). */
  private reactionsByEvent(): Map<string, Reaction[]> {
    if (this.cachedReactions) return this.cachedReactions
    const byEvent = new Map<string, Reaction[]>()
    for (const r of this.reactions()) {
      // A reaction may answer several event classes (beh:when, more than once): a key and a menu item, say.
      for (const when of r.whens) {
        let list = byEvent.get(when)
        if (!list) byEvent.set(when, (list = []))
        list.push(r)
      }
    }
    for (const list of byEvent.values()) list.sort((a, b) => a.iri.localeCompare(b.iri))
    return (this.cachedReactions = byEvent)
  }

  private reactions(): Reaction[] {
    const nn = (iri: string) => this.f.namedNode(iri)
    const g = this.f.defaultGraph()
    // Instances of beh:Reaction and of its subclasses (a block conversion, say).
    const kinds = new Set([BEH.Reaction])
    for (let grew = true; grew; ) {
      grew = false
      for (const k of [...kinds]) for (const q of this.runtime.store.match(null, nn(RDFS_SUBCLASS), nn(k), g)) if (!kinds.has(q.subject.value)) kinds.add(q.subject.value), (grew = true)
    }
    const seen = new Set<string>()
    const all = [...kinds].flatMap((k) => this.runtime.store.match(null, nn(RDF_TYPE), nn(k), g).map((q) => q.subject)).filter((r) => !seen.has(r.value) && seen.add(r.value))
    return all.map((r) => ({
      iri: r.value,
      when: this.value(r, BEH.when)?.value ?? '',
      // Its beh:when classes, and its own IRI: raising a reaction (`?node beh:raise ?reaction`) runs it on the node.
      whens: [...this.runtime.store.match(r, nn(BEH.when), null, g).map((q) => q.object.value), r.value],
      source: this.value(r, BEH.source)?.value,
      sourceClass: this.value(r, BEH.sourceClass)?.value,
      // Its queries, function and undoability, else those of the reaction it is like (beh:like).
      deletes: this.liked(r, BEH.deletes)?.value,
      inserts: this.liked(r, BEH.inserts)?.value,
      fn: this.liked(r, SEM.function)?.value,
      needs: this.runtime.store.match(r, nn(SEM.needsExtension), null, g).map((q) => q.object.value),
      undoable: this.liked(r, BEH.undoable)?.value === 'true',
    }))
  }

  /** A reaction's own value of a property, else that of the one it is like (beh:like). */
  private liked(r: Term, p: string): Term | undefined {
    const own = this.value(r, p)
    if (own) return own
    const like = this.value(r, NS.beh + 'like')
    return like ? this.value(like, p) : undefined
  }

  /** Classes of a node, with superclasses. */
  private classes(node: string): Set<string> {
    const cached = this.classCache.get(node)
    if (cached) return cached
    const out = new Set<string>()
    const todo = this.match(this.f.namedNode(node), RDF_TYPE, null).map((q) => q.object.value)
    while (todo.length) {
      const c = todo.pop()!
      if (out.has(c)) continue
      out.add(c)
      for (const q of this.runtime.store.match(this.f.namedNode(c), this.f.namedNode(RDFS_SUBCLASS), null)) todo.push(q.object.value)
    }
    this.classCache.set(node, out)
    return out
  }

  /** Whether a property is view state (beh:viewState true): an undoable reaction's change of it is not recorded. */
  private viewStates?: Set<string>
  private viewState(p: string): boolean {
    this.viewStates ??= new Set(this.runtime.store.match(null, this.f.namedNode(BEH.viewState), null).filter((q) => q.object.value === 'true').map((q) => q.subject.value))
    return this.viewStates.has(p)
  }

  /** Reactions for an event class on a component instance. */
  reactionsFor(type: string, target: string): Reaction[] {
    const candidates = this.reactionsByEvent().get(type)
    if (!candidates) return []
    const types = this.classes(target)
    return candidates.filter((r) => r.source === target || (r.sourceClass !== undefined && types.has(r.sourceClass)))
  }

  /** Where the pointer was last seen (view state, for commands that act "here"). */
  private pointer?: { x: number; y: number }

  /** The pointer's place for a command event: the RDF/HTML node under it and its distance to the viewport's edges. */
  private pointerDetail(renderer: DomRenderer): EventDetail {
    const p = this.pointer
    const view = renderer.host.ownerDocument.defaultView
    if (!p || !view) return {}
    let node: string | undefined
    for (let el: Node | null = renderer.host.ownerDocument.elementFromPoint?.(p.x, p.y) ?? null; el && el !== renderer.host; el = el.parentNode) {
      node = renderer.keyOf(el)
      if (node) break
    }
    return { node, numbers: { x: p.x, y: p.y, toEnd: view.innerWidth - p.x, toBottom: view.innerHeight - p.y } }
  }

  /** The key:Command bound to a (normalized) key combination, if any. */
  commandFor(combo: string): string | undefined {
    const store = this.runtime.store
    const type = this.f.namedNode(RDF_TYPE)
    const command = this.f.namedNode(KEY.Command)
    for (const q of store.match(null, this.f.namedNode(KEY.shortcut), null, this.f.defaultGraph())) {
      if (normalizeShortcut(q.object.value) === combo && store.match(q.subject, type, command, this.f.defaultGraph()).length) return q.subject.value
    }
    return undefined
  }

  /** Event classes recorded from a DOM event type. */
  eventClasses(domEvent: string): string[] {
    return this.runtime.store
      .match(null, this.f.namedNode(BEH.domEvent), this.f.literal(domEvent), this.f.defaultGraph())
      .map((q) => q.subject.value)
  }

  get stream(): NamedNode {
    return this.f.namedNode(this.opts.stream ?? BEH.ChangeLog)
  }

  private readonly turnListeners = new Set<(turn: Turn) => void>()
  /** What the reactions of the events being handled did, innermost last; kept only while someone listens. */
  private readonly trying: Turn['tried'][] = []

  /**
   * Hear of every event handled, those no reaction acted on included (the change log has only what
   * changed something): for a tool. An event raised while handling another is a turn of its own,
   * reported first. Nothing is collected while no one listens.
   */
  onTurn(listener: (turn: Turn) => void): () => void {
    this.turnListeners.add(listener)
    return () => void this.turnListeners.delete(listener)
  }

  /** Record an event on `target`, apply its reactions, and append it to the change log. */
  emit(type: string, target: string, detail: EventDetail = {}, reactions?: Reaction[]): Handled {
    // An effect's late answer (an upload, the host's full screen, a widget) after the runtime ended.
    if (this.runtime.ended) return { recorded: false, event: this.f.namedNode(BEH.ChangeLog), type, target: this.f.namedNode(target), reactions: [], delta: { add: [], remove: [] } }
    reactions ??= this.reactionsFor(type, target)
    // A reaction that reads all of a fragmented collection waits until it is in memory, and events after it
    // wait behind it, in order (docs/RETENTION.md §9.5).
    if (!this.releasing) {
      const wait = this.held.length ? undefined : this.runtime.fragments.reactionsWait(reactions)
      if (this.held.length || wait) {
        this.held.push([type, target, detail])
        if (this.held.length === 1) void this.release(wait)
        return { recorded: false, event: this.f.namedNode(BEH.ChangeLog), type, target: this.f.namedNode(target), reactions: [], delta: { add: [], remove: [] } }
      }
    }
    const runs = () => this.runtime.projections.reduce((n, p) => n + p.engine.stats.ruleRuns, 0)
    const before = runs()
    this.depth++
    const tried: Turn['tried'] | undefined = this.turnListeners.size ? [] : undefined
    if (tried) this.trying.push(tried)
    const t0 = tried ? performance.now() : 0
    let handled: Handled
    try {
      // An event, its reactions and the tick they cause are one turn of the watchdog's budget.
      handled = this.runtime.watchdog.turn(() => this.emitWatched(type, target, detail, reactions))
    } finally {
      this.depth--
      if (tried) this.trying.pop()
    }
    if (tried) {
      const turn: Turn = { type, target, recorded: handled.recorded, tried, added: handled.delta.add.length, removed: handled.delta.remove.length, runs: runs() - before, ms: performance.now() - t0 }
      for (const l of [...this.turnListeners]) l(turn)
    }
    // On the page's timeline (DevTools, scripts/interactions.ts): which event and how many rule runs
    // it took (an event raised while handling another counts in that one). Only the latest is kept
    // in the buffer; an observer sees every one.
    if (!this.depth && typeof performance !== 'undefined' && performance.mark) {
      performance.clearMarks('sem:turn')
      performance.mark('sem:turn', { detail: { type, runs: runs() - before } })
    }
    return handled
  }

  /** Events waiting for a fragmented collection (emit), in order. */
  private held: [string, string, EventDetail][] = []
  private releasing = false

  /** Emit the held events once what each needs is in memory. */
  private async release(first: Promise<void> | undefined) {
    if (first) await first.catch(() => {})
    while (this.held.length && !this.runtime.ended) {
      const [type, target] = this.held[0]!
      const wait = this.runtime.fragments.reactionsWait(this.reactionsFor(type, target))
      if (wait) {
        await wait.catch(() => {})
        continue
      }
      const [, , detail] = this.held.shift()!
      this.releasing = true
      try {
        this.emit(type, target, detail)
      } finally {
        this.releasing = false
      }
    }
    this.held = []
  }

  private emitWatched(type: string, target: string, detail: EventDetail, reactions: Reaction[]): Handled {
    const { f } = this
    const nn = (iri: string) => f.namedNode(iri)
    // A restored log (persistence) continues where it left off.
    if (this.sequence === 0) {
      for (const q of this.runtime.store.match(null, f.namedNode(BEH.sequence), null, this.graph)) this.sequence = Math.max(this.sequence, Number(q.object.value) || 0)
    }
    const seq = ++this.sequence
    const event = nn(`urn:semblance:event:${RUN}-${seq}`)
    const wd = this.runtime.watchdog
    wd.startedBy(event.value, type)
    const quads = [
      f.quad(event, nn(RDF_TYPE), nn(type)),
      f.quad(event, nn(BEH.target), nn(target)),
      f.quad(event, nn(BEH.sequence), f.literal(String(seq), nn(XSD_INTEGER))),
      f.quad(event, nn(BEH.at), f.literal(new Date(this.clock.now()).toISOString(), nn(XSD_DATETIME))),
    ]
    if (detail.node !== undefined) quads.push(f.quad(event, nn(BEH.node), nn(detail.node)))
    if (detail.value !== undefined) quads.push(f.quad(event, nn(BEH.value), f.literal(detail.value)))
    if (detail.checked !== undefined) quads.push(f.quad(event, nn(BEH.checked), f.literal(String(detail.checked), nn(XSD_BOOLEAN))))
    if (detail.caret !== undefined) quads.push(f.quad(event, nn(NS.beh + 'caret'), f.literal(String(detail.caret), nn(XSD_INTEGER))))
    if (detail.key !== undefined) quads.push(f.quad(event, nn(NS.beh + 'key'), f.literal(detail.key)))
    if (detail.text !== undefined) quads.push(f.quad(event, nn(NS.beh + 'text'), f.literal(detail.text)))
    if (detail.modifiers) quads.push(f.quad(event, nn(NS.beh + 'modifiers'), f.literal(detail.modifiers)))
    for (const [p, o] of detail.about ?? []) quads.push(f.quad(event, nn(p), o as NamedNode))
    for (const [name, v] of Object.entries(detail.numbers ?? {})) quads.push(f.quad(event, nn(NS.beh + name), f.literal(String(Math.round(v)), nn(XSD_INTEGER))))
    // The event is readable by reactions before it is a member of the stream.
    for (const q of quads) this.runtime.store.add(f.quad(q.subject, q.predicate, q.object, this.graph))
    const forget = () => {
      for (const q of quads) this.runtime.store.delete(f.quad(q.subject, q.predicate, q.object, this.graph))
    }

    // Every reaction sees the state before the event. Only those that change
    // something handled it (generic reactions often match and do nothing).
    const delta: Delta = { add: [], remove: [] }
    // What undoable reactions changed (recorded with the member, for undo).
    const undoable = { add: new Set<string>(), remove: new Set<string>() }
    const acted: Reaction[] = []
    const changes: Delta[] = []
    try {
      for (const r of reactions) {
        // Reactions are atomic (they see the state before the event); each is timed, so a slow one is blamed.
        const t0 = wd.clock()
        const d = this.react(r, event, nn(target))
        const ms = wd.clock() - t0
        wd.note('reaction', r.iri, target, 1, ms)
        this.trying.at(-1)?.push({ reaction: r.iri, added: d.add.length, removed: d.remove.length, ms })
        if (!d.add.length && !d.remove.length) continue
        acted.push(r)
        changes.push(d)
        delta.remove.push(...d.remove)
        delta.add.push(...d.add)
        if (r.undoable) for (const [k, qs] of [['add', d.add], ['remove', d.remove]] as const) for (const q of qs) if (!this.viewState(q.predicate.value)) undoable[k].add(quadKey(q))
      }
    } catch (e) {
      // A reaction that throws handled nothing: the event leaves no trace in the events graph.
      forget()
      throw e
    }
    if (acted.length > 1) this.warnConflicts(type, acted, changes)
    reactions = acted
    for (const r of acted) quads.push(f.quad(event, nn(BEH.handledBy), nn(r.iri)))
    // Events the reactions raise (`?node beh:raise ?class`) are requests, not state: taken out of
    // the change and raised once this event is applied and recorded.
    const raised = delta.add.filter((q) => q.predicate.value === BEH.raise && q.subject.termType === 'NamedNode' && q.object.termType === 'NamedNode')
    if (raised.length) delta.add = delta.add.filter((q) => q.predicate.value !== BEH.raise)
    // So is saying the event continues an earlier step (`$event beh:continues ?member`): its change is recorded there.
    const continues = delta.add.find((q) => q.predicate.value === BEH.continues && q.subject.equals(event) && q.object.termType === 'NamedNode')?.object as NamedNode | undefined
    if (delta.add.some((q) => q.predicate.value === BEH.continues)) delta.add = delta.add.filter((q) => q.predicate.value !== BEH.continues)
    if (!delta.add.length && !delta.remove.length && !raised.length) {
      forget()
      return { recorded: false, event, type, target: nn(target), reactions: [], delta }
    }
    // A raised event's change is part of the change that raised it: one step to undo.
    const raisedBy = detail.about?.find(([p]) => p === BEH.raisedBy)?.[1] as NamedNode | undefined
    // Its change and its member together or not at all; a recording that throws takes the event's triples out too.
    const handled = this.record(type, target, event, quads, delta, reactions, forget, undoable, raisedBy, continues)
    this.raise(raised, event)
    return handled
  }

  /** Conflicts already reported (reaction, reaction, property), each once. */
  private readonly conflicts = new Set<string>()

  /**
   * Several reactions to one event are each computed against the state before it, and their changes
   * are joined: two that set one single-valued property of one node leave both values. A property is
   * single-valued here when it is declared owl:FunctionalProperty, or when both reactions replace its
   * value (each removes a value of it and adds another). Reported once per pair and property.
   */
  private warnConflicts(type: string, acted: Reaction[], changes: Delta[]) {
    const functional = (p: string) => this.runtime.store.match(this.f.namedNode(p), this.f.namedNode(RDF_TYPE), this.f.namedNode(NS.owl + 'FunctionalProperty'), this.f.defaultGraph()).length > 0
    // For each reaction: subject + property -> the values it sets, and whether it replaces one.
    const sets = changes.map((d) => {
      const out = new Map<string, { values: Set<string>; replaces: boolean }>()
      for (const q of d.add) {
        const k = q.subject.value + ' ' + q.predicate.value
        const e = out.get(k) ?? out.set(k, { values: new Set(), replaces: false }).get(k)!
        e.values.add(termKey(q.object))
      }
      for (const q of d.remove) {
        const e = out.get(q.subject.value + ' ' + q.predicate.value)
        if (e && !e.values.has(termKey(q.object))) e.replaces = true
      }
      return out
    })
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        for (const [k, a] of sets[i]!) {
          const b = sets[j]!.get(k)
          if (!b || (a.values.size === b.values.size && [...a.values].every((v) => b.values.has(v)))) continue
          const [subject, p] = k.split(' ') as [string, string]
          if (!(a.replaces && b.replaces) && !functional(p)) continue
          const id = `${acted[i]!.iri} ${acted[j]!.iri} ${p}`
          if (this.conflicts.has(id)) continue
          this.conflicts.add(id)
          console.warn(`[semblance] <${acted[i]!.iri}> and <${acted[j]!.iri}> both set <${p}> of <${subject}> on one <${type}>; each saw the state before it, so both values are kept`)
        }
      }
    }
  }

  /** How deep raised events may raise further ones (a reaction raising itself stops here). */
  private raising = 0

  /** Raise each requested event once, in a stable order: a click on a component is addressed to its root. */
  private raise(requests: Quad[], by: NamedNode) {
    if (!requests.length || this.raising >= 8) return
    const seen = new Set<string>()
    const todo = requests
      .filter((q) => !seen.has(q.subject.value + ' ' + q.object.value) && seen.add(q.subject.value + ' ' + q.object.value))
      .sort((a, b) => (a.subject.value + a.object.value < b.subject.value + b.object.value ? -1 : 1))
    this.raising++
    try {
      for (const q of todo) {
        const detail: EventDetail = { about: [[BEH.raisedBy, by]] }
        if (q.object.value === BEH.Click) detail.node = q.subject.value + MINT_SEPARATOR + 'root'
        this.emit(q.object.value, q.subject.value, detail)
      }
    } finally {
      this.raising--
    }
  }

  /** Apply an event's change and append it to the change log, as one tick. */
  private record(type: string, target: string, event: NamedNode, quads: Quad[], delta: Delta, reactions: Reaction[], forget: () => void, undoable: { add: Set<string>; remove: Set<string> }, raisedBy?: NamedNode, continues?: NamedNode): Handled {
    const { f } = this
    const nn = (iri: string) => f.namedNode(iri)
    // The state change and the member that records it are one tick: views over the log and
    // over the state agree after every event (docs/IVM.md, decision 8).
    // The change and its member, together or not at all: what was applied before something threw is
    // taken back in the same tick, so the tick says nothing happened.
    const done: Delta[] = []
    const state = { committed: false }
    const apply = (d: Delta) => {
      const effective = this.runtime.apply(d)
      done.push(effective)
      return effective
    }
    return this.runtime.transaction(() => {
      try {
        return this.recordIn(type, target, event, quads, delta, reactions, forget, undoable, apply, state, raisedBy, continues)
      } catch (e) {
        // Once the member is written the change stands with it; before, neither does.
        if (!state.committed) {
          for (const d of done.reverse()) this.runtime.apply({ add: d.remove, remove: d.add })
          forget()
        }
        throw e
      }
    })
  }

  private recordIn(type: string, target: string, event: NamedNode, quads: Quad[], delta: Delta, reactions: Reaction[], forget: () => void, undoable: { add: Set<string>; remove: Set<string> }, apply: (d: Delta) => Delta, state: { committed: boolean }, raisedBy?: NamedNode, continues?: NamedNode): Handled {
    const { f } = this
    const nn = (iri: string) => f.namedNode(iri)
    const applied = apply(delta)
    // Event classes marked beh:recorded false (e.g. hovers) change state but stay out of the log.
    if (this.value(nn(type), BEH.recorded)?.value === 'false') {
      forget()
      return { recorded: false, event, type, target: nn(target), reactions: reactions.map((r) => r.iri), delta: applied }
    }

    // Completing the member: its effect, its predecessor, then the tree:member link
    // and the stream's head pointer.
    const int = (n: number) => f.literal(String(n), nn(XSD_INTEGER))
    const change = this.statements(event, applied, undoable, raisedBy, continues)
    // That a member was undone is state (the input graph): forgotten there, in the same tick.
    if (change.undone.length) apply({ add: [], remove: change.undone })
    // Retention takes the member in last before it is written, so nothing that may throw comes between.
    const remove = this.retain(event, Number(quads.find((q) => q.predicate.value === BEH.sequence)?.object.value ?? 0))
    const head = this.runtime.store.match(this.stream, nn(BEH.latest), null, this.graph)
    // Written for the reactions to read; written again here, so the tick's change says so (views read it).
    forget()
    this.runtime.log({
      remove: [...remove, ...head, ...change.remove],
      add: [
        ...quads,
        ...change.add,
        f.quad(event, nn(BEH.added), int(applied.add.length)),
        f.quad(event, nn(BEH.removed), int(applied.remove.length)),
        ...head.map((q) => f.quad(event, nn(BEH.previous), q.object)),
        f.quad(this.stream, nn(LDES.member), event),
        f.quad(this.stream, nn(BEH.latest), event),
      ],
    })
    state.committed = true
    this.forgetAcknowledged(remove)
    const undone = applied.add.filter((q) => q.predicate.value === BEH.undone).map((q) => q.object)
    if (undone.length) this.recallForUndo(undone)
    return { recorded: true, event, type, target: nn(target), reactions: reactions.map((r) => r.iri), delta: applied }
  }

  /**
   * The effective change of an event's undoable reactions, as rdf:Statement nodes minted under its
   * member - or, for a raised event, under the member that raised it -: beh:asserted (added),
   * beh:retracted (removed). Only what actually changed is recorded. An event that continues an earlier
   * member (beh:continues) records its change on that member, and says so (beh:continued).
   */
  private statements(event: NamedNode, applied: Delta, undoable: { add: Set<string>; remove: Set<string> }, raisedBy?: NamedNode, continues?: NamedNode): Delta & { undone: Quad[] } {
    if (!undoable.add.size && !undoable.remove.size) return { add: [], remove: [], undone: [] }
    const { f } = this
    const nn = (iri: string) => f.namedNode(iri)
    const store = this.runtime.store
    const changed = (m: NamedNode) => store.match(m, nn(BEH.asserted), null, this.graph).length + store.match(m, nn(BEH.retracted), null, this.graph).length > 0
    // That a member was undone is state, in the input graph (beh:UndoLatest writes it there).
    const undone = (m: NamedNode) => store.match(this.stream, nn(BEH.undone), m, f.defaultGraph()).length > 0
    // A raised event's change goes on the member that raised it (when it recorded one) - or on the one
    // that member continued -, as its own statements; one that takes back what that member changed
    // cancels its statement instead. So does a continuing event's, on the member it continues.
    const raiser = raisedBy && ((store.match(raisedBy, nn(BEH.continued), null, this.graph)[0]?.object as NamedNode | undefined) ?? raisedBy)
    const owner = raiser && changed(raiser) ? raiser : continues && changed(continues) && !undone(continues) ? continues : event
    const out: Quad[] = owner === continues ? [f.quad(event, nn(BEH.continued), owner)] : []
    const cancelled: Quad[] = []
    const recorded = (p: string, q: Quad) =>
      store
        .match(owner, nn(p), null, this.graph)
        .map((x) => x.object)
        .find((st) => [['subject', q.subject], ['predicate', q.predicate], ['object', q.object]].every(([k, t]) => store.match(st as NamedNode, nn(NS.rdf + k), t as Term, this.graph).length))
    let i = 0
    const tag = owner === event ? '' : `${event.value.replace(/^.*[:/]/, '')}-`
    // A triple removed and stated again (a mark's start that stayed where it was) is no change.
    const added = new Set(applied.add.map(quadKey))
    const kept = new Set(applied.remove.map(quadKey).filter((k) => added.has(k)))
    for (const [p, qs, keep, opposite] of [[BEH.asserted, applied.add, undoable.add, BEH.retracted], [BEH.retracted, applied.remove, undoable.remove, BEH.asserted]] as const) {
      for (const q of qs) {
        if (!keep.has(quadKey(q)) || kept.has(quadKey(q))) continue
        const back = owner === event ? undefined : recorded(opposite, q)
        if (back) {
          cancelled.push(...store.match(owner, nn(opposite), back, this.graph), ...store.match(back as NamedNode, null, null, this.graph))
          continue
        }
        const st = nn(`${owner.value}/~change-${tag}${i}`)
        out.push(
          f.quad(owner, nn(p), st),
          f.quad(st, nn(RDF_TYPE), nn(NS.rdf + 'Statement')),
          f.quad(st, nn(NS.rdf + 'subject'), q.subject as NamedNode),
          f.quad(st, nn(NS.rdf + 'predicate'), q.predicate as NamedNode),
          f.quad(st, nn(NS.rdf + 'object'), q.object),
        )
        i++
      }
    }
    // A change recorded after an undo forgets what was undone (the redo stack): the undone members' recorded
    // changes go, and that they were undone, so neither Redo nor Undo offers them again. It costs what was
    // undone, each undone step forgotten once.
    const forgotten = i || cancelled.length ? this.forgetUndone() : { undone: [], log: [] }
    return { add: out, remove: [...cancelled, ...forgotten.log], undone: forgotten.undone }
  }

  /**
   * What a newly recorded change forgets: that the log's members were undone (beh:undone, in the input
   * graph) and their recorded changes (in the log's graph).
   */
  private forgetUndone(): { undone: Quad[]; log: Quad[] } {
    const store = this.runtime.store
    const nn = (iri: string) => this.f.namedNode(iri)
    const undone = store.match(this.stream, nn(BEH.undone), null, this.f.defaultGraph())
    const log: Quad[] = []
    for (const u of undone)
      for (const p of [BEH.asserted, BEH.retracted])
        for (const q of store.match(u.object as NamedNode, nn(p), null, this.graph)) log.push(q, ...store.match(q.object as NamedNode, null, null, this.graph))
    return { undone, log }
  }

  /**
   * The change log's retention (src/retention/, docs/RETENTION.md): its policies, read from the graph,
   * say which members stay once one more is appended; what leaves goes with its recorded change, by
   * its policy's exit (dropped, or offloaded to the browser's storage). The members already in the
   * graph (a remembered log) are taken in at first use.
   */
  private retained() {
    const runtime = this.runtime
    const existing = runtime.retention.get(this.stream.value)
    if (existing) return existing
    const store = runtime.store
    const f = this.f
    const stream = runtime.retention.stream(this.stream.value, {
      graph: this.graph.value,
      closure: (m) => {
        const out = [...store.match(this.stream, f.namedNode(LDES.member), m, this.graph), ...store.match(m, null, null, this.graph)]
        // Its recorded change (for undo) goes with it.
        for (const p of [BEH.asserted, BEH.retracted]) for (const q of store.match(m, f.namedNode(p), null, this.graph)) out.push(...store.match(q.object as NamedNode, null, null, this.graph))
        return out
      },
      write: (delta) => this.writeLog(delta),
      leaveFirst: () => store.match(this.stream, f.namedNode(BEH.undone), null, f.defaultGraph()).map((q) => q.object.value),
      // An undone member is stored without its recorded change: its redo goes with it, and a recall
      // never offers to undo it again.
      // That its announcement was acknowledged (ret:acknowledged, in the input graph) goes with it, so a
      // recall does not show it again.
      storable: (m, closure) => {
        const seen = store.match(m, f.namedNode(NS.ret + 'acknowledged'), null, f.defaultGraph())
        if (!store.match(this.stream, f.namedNode(BEH.undone), m, f.defaultGraph()).length) return seen.length ? [...closure, ...seen] : closure
        const statements = new Set(store.match(m, null, null, this.graph).filter((q) => q.predicate.value === BEH.asserted || q.predicate.value === BEH.retracted).map((q) => q.object.value))
        return [...closure.filter((q) => !statements.has(q.subject.value) && !((q.predicate.value === BEH.asserted || q.predicate.value === BEH.retracted) && q.subject.equals(m))), ...seen]
      },
      crossed: (kind) => {
        if (!runtime.ended) this.emit(kind === 'offloaded' ? NS.ret + 'Offloaded' : NS.ret + 'Dropped', this.stream.value)
      },
    })
    const found = store
      .match(this.stream, f.namedNode(LDES.member), null, this.graph)
      .map((m) => ({ iri: m.object.value, seq: Number(this.value(m.object, BEH.sequence)?.value ?? 0), at: Date.parse(this.value(m.object, BEH.at)?.value ?? '') || 0 }))
    const leaving = stream.load(found, this.clock.now())
    if (leaving.length) this.writeLog({ add: [], remove: leaving })
    return stream
  }

  /** A change to the log's graph; members it retires take with them that they were acknowledged (input graph). */
  private writeLog(delta: Delta) {
    this.runtime.log(delta)
    this.forgetAcknowledged(delta.remove)
  }

  /** The members `removed` retires (their tree:member links): that their announcement was acknowledged goes too. */
  private forgetAcknowledged(removed: Quad[]) {
    const store = this.runtime.store
    const f = this.f
    const seen: Quad[] = []
    for (const q of removed) {
      if (q.predicate.value !== LDES.member || !q.subject.equals(this.stream)) continue
      seen.push(...store.match(q.object as NamedNode, f.namedNode(NS.ret + 'acknowledged'), null, f.defaultGraph()))
    }
    if (seen.length) this.runtime.apply({ add: [], remove: seen })
  }

  /** Take a new member in: what no policy keeps any more, to remove in the same write. */
  private retain(event: NamedNode, seq: number): Quad[] {
    const now = this.clock.now()
    return this.retained().append({ iri: event.value, seq, at: now }, now)
  }

  /**
   * After an undo reached one of the oldest undoable members in memory, the most recent offloaded
   * ones come back from storage, so the next undo finds them (undo is bounded by storage, not memory).
   */
  private recallForUndo(undone: Term[]) {
    const stream = this.runtime.retention.get(this.stream.value)
    if (!stream) return
    for (const policy of stream.policies()) {
      if (!policy.having.includes(BEH.asserted) && !policy.having.includes(BEH.retracted)) continue
      if (!stream.stored(policy.iri)) continue
      const oldest = [...stream.retention.recalled(), ...stream.retention.queue(policy.iri)].slice(0, UNDO_LOW_WATER).map((m) => m.iri)
      const near = undone.some((m) => oldest.includes(m.value)) || oldest.length < UNDO_LOW_WATER
      if (near) void stream.recall(RECALL_STEP, policy.iri)
    }
  }

  /** Stream members, most recent first, with all their triples (walks back from the head). */
  recent(n = 5): Quad[][] {
    const store = this.runtime.store
    const out: Quad[][] = []
    for (let m = this.value(this.stream, BEH.latest); m && out.length < n; m = this.value(m, BEH.previous)) {
      const quads = store.match(m, null, null, this.graph)
      if (!quads.length) break
      out.push(quads)
    }
    return out
  }

  private react(r: Reaction, event: NamedNode, target: NamedNode): Delta {
    const store = this.runtime.store
    const useFn = r.fn && (!store.sparql || this.opts.prefer === 'function' || (!r.deletes && !r.inserts) || !r.needs.every((g) => store.extensions?.has(g)))
    if (useFn) {
      const fn = this.opts.functions?.[r.fn!] ?? builtinReactions[r.fn!]
      if (!fn) throw new Error(`No reaction function registered for "${r.fn}" (<${r.iri}>)`)
      return fn({ runtime: this.runtime, event, target, match: this.match, object: (s, p) => this.value(s, p) })
    }
    const run = (q: string | undefined) => {
      if (!q) return []
      const prefixes = prefixesFor(this.runtime.store)
      const text = (prefixes + '\n' + q).replaceAll('$event', `<${event.value}>`).replaceAll('$this', `<${target.value}>`)
      try {
        return this.runtime.store.construct(text, this.graphs)
      } catch (e) {
        throw new Error(`Reaction <${r.iri}> failed: ${storeFailure(this.runtime.store, e, text)}`, { cause: e })
      }
    }
    return { remove: run(r.deletes), add: run(r.inserts) }
  }

  /**
   * Record DOM interactions inside a rendered projection. For each DOM event,
   * the innermost component with a matching reaction receives the RDF event.
   * Content mounted in the projection's host-owned slots (another projection, a
   * sandbox) is left to whoever mounted it. With `onError`, a reaction or rule that
   * throws while an event is handled is reported there instead of thrown (a sandbox
   * keeps its failures to itself).
   */
  attach(renderer: DomRenderer, handledBy: (h: Handled) => void = () => {}, onError?: (e: Error) => void): () => void {
    const domTypes = new Set(this.runtime.store.match(null, this.f.namedNode(BEH.domEvent), null).map((q) => q.object.value))
    const doc = renderer.host.ownerDocument
    // After every handled event and every flush (an overlay the address, a timer or a command
    // opened), the focus follows the modal overlays.
    const modals = new ModalFocus(renderer)
    const unpatched = renderer.onPatched(() => modals.settle())
    const onHandled = (h: Handled) => {
      handledBy(h)
      modals.settle()
    }
    const apple = /Mac|iPhone|iPad/.test(doc.defaultView?.navigator?.platform ?? '')
    // Key presses a reaction handled are not also the keyboard layer's (nor the browser's).
    const consumed = new WeakSet<Event>()
    // The modifiers of the press under way: a focus it moves carries them (Shift+click extends).
    let pressed: string | undefined
    const press = (e: Event) => void (pressed = e.type === 'pointerdown' ? modifiersOf(e as PointerEvent, apple) : undefined)
    const guarded =
      <E extends Event>(handle: (e: E) => void) =>
      (e: E) => {
        if (!onError) return handle(e)
        try {
          handle(e)
        } catch (err) {
          onError(err as Error)
        }
      }
    const listener = guarded((e: Event) => {
      // A selection is reported by its own handler (below), from the document's; a field's own
      // selectionchange (browsers fire one at inputs too) is not a rich text region's.
      if (e.type === 'selectionchange') return
      if (renderer.inSlot(e.target as Node)) return
      // In a rich text region (data-sem-text-root) the browser edits nothing: every edit it would make
      // is an event, and the rendering of the graph's change is what shows (docs/BLOCKS.md).
      // A form control inside a region edits itself.
      const region = (e.target as Element).closest?.('input, textarea') ? null : regionOf(e.target as Node)
      if (region && e.type === 'beforeinput' && e.cancelable) e.preventDefault()
      // Keys pressed to compose (an IME's Enter) are the composition's, not the editor's.
      if (region && e.type === 'keydown' && (e as KeyboardEvent).isComposing) return
      // Key events carry their combination; an event class may name the keys it is for (beh:key).
      const combo = e.type.startsWith('key') && (e as KeyboardEvent).key ? comboOf(e as KeyboardEvent, apple) : undefined
      const inputType = e.type === 'beforeinput' ? (e as InputEvent).inputType : undefined
      const types = this.eventClasses(e.type).filter((t) => (combo === undefined || this.forKey(t, combo)) && (inputType === undefined || this.forInputType(t, inputType)))
      if (!types.length) return
      const rich = region ? this.textDetail(e, region) : undefined
      let node: string | undefined
      for (let el = e.target as Node | null; el && el !== renderer.host; el = el.parentNode) {
        const key = renderer.keyOf(el)
        node ??= key
        const focus = key && renderer.index.focusOf(key)
        if (!focus) continue
        for (const type of types) {
          const reactions = this.reactionsFor(type, focus)
          if (!reactions.length) continue
          const control = e.target as HTMLInputElement
          const detail: EventDetail = { node }
          if (e.type !== 'click' && e.type !== 'mouseover' && 'value' in control && typeof control.value === 'string') detail.value = control.value
          if (control.type === 'checkbox') detail.checked = control.checked
          if (detail.value !== undefined && typeof control.selectionStart === 'number') detail.caret = control.selectionStart
          if (combo !== undefined) detail.key = combo
          // A press that types a character (no Mod or Alt held) says which, as typed.
          const typed = e as KeyboardEvent
          if (combo !== undefined && typed.key.length === 1 && !typed.ctrlKey && !typed.metaKey && !typed.altKey) detail.text = typed.key
          if (rich) {
            detail.about = [...(detail.about ?? []), ...rich.about]
            detail.numbers = { ...detail.numbers, ...rich.numbers }
            if (rich.text !== undefined) detail.text = rich.text
          }
          if (e.type === 'focusin') detail.modifiers = pressed
          else if (combo === undefined && 'shiftKey' in e) detail.modifiers = modifiersOf(e as MouseEvent, apple)
          const custom = (e as CustomEvent).detail
          if (custom && typeof custom === 'object') {
            // Numbers are beh:* integers (a measure the host could not take is left out); a string names a
            // rendered node (beh:onto: where a move was let go).
            detail.numbers = { ...detail.numbers }
            for (const [name, v] of Object.entries(custom as Record<string, unknown>)) {
              if (typeof v === 'number' && Number.isFinite(v)) detail.numbers[name] = v
              else if (typeof v === 'string') (detail.about ??= []).push([NS.beh + name, this.f.namedNode(v)])
            }
          }
          const before = this.focusAt(renderer, focus, e.target as Node)
          const handled = this.emit(type, focus, detail, reactions)
          // Reactions that changed nothing let the event reach the enclosing components
          // (a generic reaction on c:Button must not swallow its container's click).
          if (!handled.recorded && !handled.delta.add.length && !handled.delta.remove.length) continue
          // A key or a right click a reaction used is not also the browser's (its shortcut, its context menu).
          if (combo !== undefined || e.type === 'contextmenu') e.preventDefault(), consumed.add(e)
          onHandled(handled)
          if (region && (e.type === 'copy' || e.type === 'cut')) this.writeClipboard(e as ClipboardEvent, renderer, focus)
          this.placeCaret(renderer, focus)
          this.placeText(renderer, focus)
          this.placeFocus(renderer, focus, before)
          // An Escape a field used put it back as it was on entering: its text selected, for typing to replace.
          if (combo === 'escape') (e.target as Element).closest?.<HTMLInputElement>('[data-sem-select-on-focus]')?.select?.()
          return
        }
      }
    })
    // Drag and drop (ontology/layers/dragdrop.ttl): the pointer gesture (below), and its keys before
    // any other key handling - on the host for keys inside it, on the document for the rest.
    const drags = new DragHost(this, renderer, onHandled)
    const dragKeys = (e: Event) => {
      if ((e.currentTarget === doc) === renderer.host.contains(originOf(e) as Node)) return
      if (drags.key(e as KeyboardEvent, apple)) e.preventDefault(), e.stopImmediatePropagation()
    }
    const native = (e: Event) => (e.target as Element).closest?.('[data-sem-gesture=drag]') && e.preventDefault()
    renderer.host.addEventListener('keydown', dragKeys)
    doc.addEventListener('keydown', dragKeys)
    renderer.host.addEventListener('dragstart', native)
    // Pressing inside an element marked data-sem-keep-focus (a typeahead's list) leaves the focus
    // where it is, so the field keeps it while one of its options is clicked.
    const keepFocus = (e: Event) => (e.target as Element).closest?.('[data-sem-keep-focus]') && e.preventDefault()
    renderer.host.addEventListener('mousedown', keepFocus)
    for (const t of domTypes) renderer.host.addEventListener(t, listener)
    // A field marked data-sem-controlled shows what the graph says once its input is handled,
    // also when nothing changed (a code input drops characters its charset does not allow).
    const controlled = (e: Event) => {
      const field = e.target as HTMLInputElement
      const key = field.hasAttribute?.('data-sem-controlled') ? renderer.keyOf(field) : undefined
      if (!key) return
      const value = new Map(renderer.index.attributes(key)).get('value') ?? ''
      if (field.value !== value) field.value = value
    }
    renderer.host.addEventListener('input', controlled)
    // A field marked data-sem-select-on-focus holds a value typing replaces (a sheet's cell). The press
    // that enters it selects its text, as Tab does: once the click is over, for the browser places a
    // caret where the press was, unless the press dragged a selection of its own. A press in it
    // while it has the focus places the caret as usual.
    let entering: Element | null | undefined
    const pressedInto = (e: Event) => {
      const field = (e.target as Element).closest?.('[data-sem-select-on-focus]')
      entering = field !== deepActive(doc) ? field : undefined
    }
    const selectEntered = (e: Event) => {
      const field = entering as HTMLInputElement | null | undefined
      entering = undefined
      if (field && field === e.target && field.selectionStart === field.selectionEnd) field.select?.()
    }
    renderer.host.addEventListener('pointerdown', pressedInto, true)
    renderer.host.addEventListener('click', selectEntered)
    const gestures = (e: Event) => renderer.inSlot(e.target as Node) || this.gesture(e as PointerEvent, renderer, drags)
    renderer.host.addEventListener('pointerdown', gestures)
    renderer.host.addEventListener('pointerdown', press, true)
    renderer.host.addEventListener('pointerup', press, true)
    // Keyboard layer: a key combination activates the element that declares it. A field it focuses
    // remembers where the focus was, to give it back on an Escape nothing else uses.
    const cameFrom = new WeakMap<Element, HTMLElement | null>()
    const keys = guarded((e: Event) => {
      const k = e as KeyboardEvent
      if (!k.key || consumed.has(k) || ['Shift', 'Control', 'Alt', 'Meta'].includes(k.key)) return
      // An open modal dialog keeps the focus: Tab goes round inside it.
      if (trapTab(k, () => renderer.marked('aria-modal'))) return k.preventDefault()
      // Keys in slot content are the mounted projection's own (its bus navigates it).
      const origin = originOf(k) as Element | null
      if (origin && renderer.host.contains(origin) && !renderer.inSlot(origin) && (sizeByKey(k, renderer) || moveByKey(k, renderer) || navigate(k))) return k.preventDefault()
      // A linked menu item uses an anchor so Enter follows its destination. Menu
      // keyboard semantics also require Space to choose that same item.
      if (k.key === ' ' && origin && renderer.host.contains(origin) && !renderer.inSlot(origin) &&
        origin?.matches?.('a[role="menuitem"]')) {
        k.preventDefault()
        ;(origin as HTMLElement).click()
        return
      }
      // Tab stays inside an open modal overlay.
      if (modals.tab(k)) return k.preventDefault()
      const combo = comboOf(k, apple)
      const typing = origin?.closest?.('input, textarea, select, [contenteditable]')
      if (typing && !combo.startsWith('mod+') && k.key !== 'Escape') return
      // An Escape nothing used in a field a shortcut focused: back to where the focus was.
      const back = typing && combo === 'escape' ? cameFrom.get(typing) : undefined
      if (typing && back !== undefined) {
        k.preventDefault()
        cameFrom.delete(typing)
        if (back?.isConnected && back !== doc.body) back.focus?.()
        else (typing as HTMLElement).blur?.()
        return
      }
      // Commands (key:Command) are graph nodes, not elements: the press becomes their event,
      // carrying where the pointer is (the node under it, its distance to the edges).
      const command = this.commandFor(combo)
      if (command && !(typing && this.value(this.f.namedNode(command), KEY.whileTyping)?.value === 'false')) {
        k.preventDefault()
        const handled = this.emit(KEY.Press, command, this.pointerDetail(renderer))
        if (handled.recorded || handled.delta.add.length || handled.delta.remove.length) onHandled(handled)
        return
      }
      // Horizontal arrows follow the reading direction: in a right-to-left page, ArrowLeft is "next".
      const flipped = mirrored(combo)
      const el = renderer.marked('data-sem-shortcut').find((x) => {
        const own = x.getAttribute('data-sem-shortcut')
        return (own === combo ? flipped === combo || !rightToLeft(x) : flipped !== combo && own === flipped && rightToLeft(x)) && !renderer.inSlot(x)
      }) as HTMLElement | undefined
      if (!el && combo === 'escape') {
        // Escape dismisses the most recent open overlay: its control marked data-sem-escape. It
        // never reaches behind the last open modal: one without such a control (c:dismissible
        // false) keeps Escape from closing what is under it.
        const open = (x: Element) => !x.closest('[hidden]') && !renderer.inSlot(x)
        const modal = renderer.marked('aria-modal').filter((x) => x.getAttribute('aria-modal') === 'true' && open(x)).at(-1)
        const dismiss = renderer.marked('data-sem-escape').filter((x) => open(x) && !(modal && before(x, modal))).at(-1) as HTMLElement | undefined
        if (!dismiss) return
        k.preventDefault()
        // A disclosure's toggle (aria-expanded) takes the focus back from what it closes.
        if (dismiss.hasAttribute('aria-expanded')) dismiss.focus?.()
        dismiss.click()
        return
      }
      if (!el || el.closest('[hidden], [inert]')) return
      k.preventDefault()
      const field = el.matches('input, textarea, select') ? el : (el.querySelector('input:not([type=checkbox]):not([type=radio]), textarea, select') as HTMLElement | null)
      if (field) {
        const from = deepActive(doc) as HTMLElement | null
        field.focus()
        ;(field as HTMLInputElement).select?.()
        if (from !== field) {
          cameFrom.set(field, from)
          field.addEventListener('focusout', () => cameFrom.delete(field), { once: true })
        }
        return
      }
      const control = el.matches('button, a, [role=button], input') ? el : (el.querySelector('button, a, [role=button], input') as HTMLElement | null)
      ;(control ?? el).click()
    })
    doc.addEventListener('keydown', keys)
    // A press outside an open disclosure that asks for it (data-sem-dismiss-outside on its toggle)
    // closes it: the toggle is clicked, so its own reactions do it, as Escape does above.
    const outside = (e: Event) => {
      const target = originOf(e) as Node
      for (const toggle of renderer.marked('data-sem-dismiss-outside') as HTMLElement[]) {
        if (toggle.closest('[hidden]')) continue
        const region = toggle.getAttribute('aria-controls')
        const panel = region ? elementById(renderer.host, region) : null
        if (toggle.contains(target) || panel?.contains(target)) continue
        toggle.click()
      }
    }
    doc.addEventListener('pointerdown', outside, true)
    const track = (e: Event) => {
      const p = e as PointerEvent
      this.pointer = { x: p.clientX, y: p.clientY }
    }
    doc.addEventListener('pointermove', track, { passive: true })
    // Where the selection is in a rich text region is graph state (unrecorded events, as a hover is):
    // the region's component hears where it went, after the browser moved it (arrows, a click).
    const selected = guarded(() => {
      const sel = doc.getSelection?.()
      // The selection the bus itself just placed is not news (selectionchange comes in a later task).
      const placed = this.placed
      this.placed = undefined
      if (placed && sel && sel.anchorNode === placed.anchorNode && sel.anchorOffset === placed.anchorOffset && sel.focusNode === placed.focusNode && sel.focusOffset === placed.focusOffset) return
      const region = sel?.anchorNode ? regionOf(sel.anchorNode) : null
      if (!region || !renderer.host.contains(region) || renderer.inSlot(region)) return
      // Only while the region has the focus: a toolbar's field or button taking it leaves the selection where it was.
      const active = deepActive(doc)
      if ((active !== region && !region.contains(active)) || active?.matches?.('input, textarea')) return
      const types = this.eventClasses('selectionchange')
      for (let el: Node | null = region; el && el !== renderer.host; el = el.parentNode) {
        const key = renderer.keyOf(el)
        const focus = key && renderer.index.focusOf(key)
        if (!focus) continue
        for (const type of types) {
          const reactions = this.reactionsFor(type, focus)
          if (!reactions.length) continue
          const rich = this.textDetail(new (doc.defaultView?.Event ?? Event)('selectionchange'), region)
          const handled = this.emit(type, focus, { node: key, about: rich.about, numbers: rich.numbers }, reactions)
          if (handled.recorded || handled.delta.add.length || handled.delta.remove.length) onHandled(handled)
          // A caret outside any text (in something not editable, as a typeset formula) goes where the graph put it.
          if (sel && sel.isCollapsed && !holderOf(sel.anchorNode)) this.placeIn(region)
          return
        }
      }
    })
    doc.addEventListener('selectionchange', selected)
    // Composition (an IME, many phone keyboards) cannot be cancelled: the browser edits the text, and
    // when it is done the difference is recorded as the text typed over the range it replaced, then the
    // holder is rendered from the graph again.
    const composing = new WeakMap<Element, { node: string; before: string; wide: boolean }>()
    const compositionStart = guarded((e: Event) => {
      const region = regionOf(e.target as Node)
      const sel = region && selectionIn(region)
      const before = sel && holderText(region, sel.anchor.node)
      // A composition over a selection of several blocks: the browser changes them all.
      if (region && sel && typeof before === 'string') composing.set(region, { node: sel.anchor.node, before, wide: sel.anchor.node !== sel.focus.node })
    })
    const compositionEnd = guarded((e: Event) => {
      const region = regionOf(e.target as Node)
      const started = region && composing.get(region)
      if (!region || !started) return
      composing.delete(region)
      const after = holderText(region, started.node) ?? started.before
      const a = [...started.before]
      const b = [...after]
      let head = 0
      while (head < a.length && head < b.length && a[head] === b[head]) head++
      let tail = 0
      while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
      const inserted = b.slice(head, b.length - tail).join('')
      const range = { start: { node: started.node, offset: head }, end: { node: started.node, offset: a.length - tail }, covers: [] }
      const holder = region.querySelector(`[data-sem-text="${started.node.replace(/["\\]/g, '\\$&')}"]`)
      const target = holder ?? region
      const synthetic = Object.assign(new (doc.defaultView?.Event ?? Event)('beforeinput', { bubbles: true, cancelable: false }), {
        inputType: 'insertText',
        data: inserted,
        semRange: range,
      })
      target.dispatchEvent(synthetic)
      // What the browser changed: the block composed in (or the region, when it spanned several).
      renderer.resync(started.wide || !holder ? region : holder)
      this.placeIn(region)
    })
    renderer.host.addEventListener('compositionstart', compositionStart)
    renderer.host.addEventListener('compositionend', compositionEnd)
    // Entering a navigable component by Tab puts the rest of its parts out of the tab order.
    const entered = (e: Event) => {
      const part = e.target as HTMLElement
      if (renderer.inSlot(part)) return
      const root = part.closest?.('[data-sem-nav-items]')
      if (root && part.matches(root.getAttribute('data-sem-nav-items')!)) rove(root, part)
    }
    renderer.host.addEventListener('focusin', entered)
    return () => {
      for (const t of domTypes) renderer.host.removeEventListener(t, listener)
      renderer.host.removeEventListener('input', controlled)
      renderer.host.removeEventListener('pointerdown', pressedInto, true)
      renderer.host.removeEventListener('click', selectEntered)
      renderer.host.removeEventListener('pointerdown', gestures)
      renderer.host.removeEventListener('pointerdown', press, true)
      renderer.host.removeEventListener('pointerup', press, true)
      renderer.host.removeEventListener('keydown', dragKeys)
      doc.removeEventListener('keydown', dragKeys)
      renderer.host.removeEventListener('dragstart', native)
      renderer.host.removeEventListener('mousedown', keepFocus)
      drags.dispose()
      doc.removeEventListener('keydown', keys)
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('pointermove', track)
      doc.removeEventListener('selectionchange', selected)
      renderer.host.removeEventListener('compositionstart', compositionStart)
      renderer.host.removeEventListener('compositionend', compositionEnd)
      renderer.host.removeEventListener('focusin', entered)
      unpatched()
    }
  }

  /** Whether an event class is recorded for an input type: any, unless it names some (beh:inputType). */
  private forInputType(type: string, inputType: string): boolean {
    const types = this.runtime.store.match(this.f.namedNode(type), this.f.namedNode(NS.beh + 'inputType'), null, this.f.defaultGraph())
    return !types.length || types.some((q) => q.object.value === inputType)
  }

  /**
   * What an event in a rich text region says about the text (src/behaviour/text.ts): an edit
   * (beforeinput) its input type, its data and the range it acts on - the browser's target range,
   * else the selection - with the holders wholly inside it (beh:covers); any other event the
   * selection, as a range and as its anchor and focus.
   */
  private textDetail(e: Event, region: Element): { about: [string, Term][]; numbers: Record<string, number>; text?: string } {
    const f = this.f
    const about: [string, Term][] = []
    const numbers: Record<string, number> = {}
    const point = (name: string, p: TextPoint) => {
      about.push([NS.beh + name + 'Block', f.namedNode(p.node)])
      numbers[name + 'Offset'] = p.offset
    }
    const sel = selectionIn(region)
    let range = (e as Event & { semRange?: ReturnType<typeof rangeOf> }).semRange
    let text: string | undefined
    if (e.type === 'beforeinput') {
      const input = e as InputEvent
      about.push([NS.beh + 'inputType', f.literal(input.inputType)])
      text = input.data ?? input.dataTransfer?.getData?.('text/plain') ?? undefined
      const target = input.getTargetRanges?.()?.[0]
      if (!range && target) range = rangeOf(region, target)
    }
    if (!range && sel) {
      const backward = sel.anchor.node === sel.focus.node ? sel.focus.offset < sel.anchor.offset : this.precedes(region, sel.focus.node, sel.anchor.node)
      const [start, end] = backward ? [sel.focus, sel.anchor] : [sel.anchor, sel.focus]
      const doc = region.ownerDocument
      const r = doc.getSelection?.()?.rangeCount ? doc.getSelection()!.getRangeAt(0) : undefined
      range = r ? rangeOf(region, r) : { start, end, covers: [] }
    }
    if (range) {
      point('start', range.start)
      point('end', range.end)
      for (const c of range.covers) about.push([NS.beh + 'covers', f.namedNode(c)])
      // A copy or a cut also names every block wholly inside the range, text or not (what it takes).
      if (e.type === 'copy' || e.type === 'cut') for (const c of componentsWithin(region, range)) about.push([NS.beh + 'within', f.namedNode(c)])
    }
    if (sel) {
      point('anchor', sel.anchor)
      point('focus', sel.focus)
    }
    return { about, numbers, text }
  }

  /**
   * A copy or a cut a component with a rich text region handled: the clipboard is written from what it
   * copied (its c:clipboard document, docs/BLOCKS.md) - the document's HTML as the screen renders it,
   * its Text modality (Markdown) and its Turtle (<component>/~clipboard-turtle).
   */
  private writeClipboard(e: ClipboardEvent, renderer: DomRenderer, focus: string) {
    const data = e.clipboardData
    const doc = this.runtime.store.match(this.f.namedNode(focus), this.f.namedNode(NS.c + 'clipboard'), null, this.f.defaultGraph())[0]?.object
    if (!data || !doc) return
    const markdown = toText(this.textOf(doc.value).index, doc.value)
    data.setData('text/html', toHTML(renderer.index, doc.value))
    data.setData('text/plain', markdown)
    data.setData('text/markdown', markdown)
    data.setData('text/turtle', toText(renderer.index, focus + MINT_SEPARATOR + 'clipboard-turtle'))
    e.preventDefault()
  }

  /**
   * A Text-modality projection of a clipboard document: one per document, the last few kept (each is
   * stepped every tick while it is); the oldest is let go when another is needed.
   */
  private textOf(root: string): Projection {
    let p = this.clipboardTexts.get(root)
    if (p) {
      // Most recently used last: the oldest is the first to go.
      this.clipboardTexts.delete(root)
      this.clipboardTexts.set(root, p)
      return p
    }
    while (this.clipboardTexts.size >= CLIPBOARD_TEXTS) {
      const [oldest, old] = this.clipboardTexts.entries().next().value!
      this.clipboardTexts.delete(oldest)
      this.runtime.unproject(old)
    }
    this.clipboardTexts.set(root, (p = this.runtime.project({ modality: MOD.Text, layers: [], prefer: this.opts.prefer, name: `clipboard-${++this.clipboardSeq}`, roots: [root] })))
    return p
  }

  private readonly clipboardTexts = new Map<string, Projection>()
  private clipboardSeq = 0

  /** Whether one text holder of a region comes before another in document order. */
  private precedes(region: Element, a: string, b: string): boolean {
    const holder = (n: string) => region.querySelector(`[data-sem-text="${n.replace(/["\\]/g, '\\$&')}"]`)
    const x = holder(a)
    const y = holder(b)
    return !!x && !!y && before(x, y)
  }

  /** The selection the bus placed last (its selectionchange is not news). */
  private placed?: { anchorNode: Node | null; anchorOffset: number; focusNode: Node | null; focusOffset: number }

  /** Put the browser's selection where a region says, and remember it. */
  private placeIn(region: Element) {
    if (!placeSelection(region)) return
    const sel = region.ownerDocument.getSelection?.()
    if (sel) this.placed = { anchorNode: sel.anchorNode, anchorOffset: sel.anchorOffset, focusNode: sel.focusNode, focusOffset: sel.focusOffset }
  }

  /**
   * After an event a component with a rich text region handled, the browser's selection goes where
   * the region's rendering says (data-sem-text-root), if the focus is in the region.
   */
  private placeText(renderer: DomRenderer, focus: string) {
    const root = renderer.nodeOf(focus + MINT_SEPARATOR + 'root') as HTMLElement | undefined
    const region = root?.matches?.('[data-sem-text-root]') ? root : root?.querySelector?.('[data-sem-text-root]')
    if (!region || owningFocus(renderer.keyOf(region) ?? '') !== focus) return
    const active = deepActive(region.ownerDocument)
    if (active !== region && !region.contains(active)) return
    // A field inside the region (a block's address) keeps its own caret.
    if (active?.matches?.('input, textarea')) return
    this.placeIn(region)
  }

  /** Whether an event class is recorded for a key combination: any key, unless it names some (beh:key). */
  private forKey(type: string, key: string): boolean {
    const keys = this.runtime.store.match(this.f.namedNode(type), this.f.namedNode(NS.beh + 'key'), null, this.f.defaultGraph())
    return !keys.length || keys.some((q) => q.object.value === key)
  }

  /**
   * A text control rendered with data-sem-caret keeps its caret where the graph says
   * after an event its component handled (rewriting the value would put it at the end).
   */
  private placeCaret(renderer: DomRenderer, focus: string) {
    const root = renderer.nodeOf(focus + MINT_SEPARATOR + 'root') as HTMLElement | undefined
    // Only the component's own control (not one of a component nested in it).
    const field = [...(root?.querySelectorAll?.('[data-sem-caret]') ?? [])].find((el) => owningFocus(renderer.keyOf(el) ?? '') === focus) as
      | HTMLTextAreaElement
      | undefined
    const at = Number(field?.getAttribute('data-sem-caret'))
    if (!field || !Number.isFinite(at) || typeof field.setSelectionRange !== 'function') return
    if (deepActive(field.ownerDocument) !== field) field.focus?.()
    if (field.selectionStart !== at || field.selectionEnd !== at) field.setSelectionRange(at, at)
  }

  /** Where the focus is as an event reaches a component: in it or not, and the elements around it. */
  private focusAt(renderer: DomRenderer, focus: string, target: Node) {
    const doc = target.ownerDocument
    const active = deepActive(doc) ?? null
    const root = renderer.nodeOf(focus + MINT_SEPARATOR + 'root') as HTMLElement | undefined
    const around: Element[] = []
    for (let el = active?.parentElement; el && el !== renderer.host; el = el.parentElement) around.push(el)
    const inside = !!active && active !== doc?.body && !!root?.contains(active)
    // The marks standing before the event: a closed overlay's trigger keeps one, to have the focus back on closing.
    const marks = new Set(inside ? renderer.marked('data-sem-takes-focus').map((el) => renderer.keyOf(el)) : [])
    return { active, inside, around, marks }
  }

  /**
   * After an event a component handled, the element its rendering marks data-sem-takes-focus (a
   * month grid's active day, a date field's button once its popup closed; an element that is not a
   * control stands for its first control: an open menu's popup, its first item) gets the focus, if the
   * focus was in the component when the event came: unless it is in a text field (typing keeps it).
   * Only a mark this event made asks for it: one that stood before the event (the closed popover in a
   * panel whose size handle has the focus) says nothing about this event.
   * If the focused element went away or was hidden, the nearest mark this event made around where it
   * was wins; and if nothing has placed the focus since, the nearest standing one; either way without
   * scrolling to it (nobody asked to go there). A closed modal's focus is settled by ModalFocus alone,
   * even when that is the page (it was opened from there, and what ran in it may have changed the page).
   * An input whose aria-activedescendant names an option keeps that option in view.
   */
  private placeFocus(renderer: DomRenderer, focus: string, at: ReturnType<EventBus['focusAt']>) {
    const root = renderer.nodeOf(focus + MINT_SEPARATOR + 'root') as HTMLElement | undefined
    for (const field of root?.querySelectorAll?.<HTMLElement>('[aria-activedescendant]') ?? []) {
      elementById(field, field.getAttribute('aria-activedescendant')!)?.scrollIntoView?.({ block: 'nearest' })
    }
    const { active, inside, around, marks } = at
    if (!active || !inside) return
    const shown = (el: Element) => el.isConnected && !el.closest('[hidden], [inert]')
    const lost = !shown(active)
    // Gone, but already placed by something that knows better (a closed modal gave it back to its
    // opener): not lost. Only the page, or the renderer's guess at a nearby control, is.
    const now = deepActive(active.ownerDocument)
    if (lost && now && now !== now.ownerDocument.body && now !== renderer.refocused && shown(now)) return
    if (lost && around.some((el) => el.getAttribute('aria-modal') === 'true')) return
    if (!lost && active.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, [contenteditable]:not([contenteditable=false])')) return
    const marked = (scope: Element, made: boolean) => [...scope.querySelectorAll<HTMLElement>('[data-sem-takes-focus]')].filter((el) => shown(el) && (!made || !marks.has(renderer.keyOf(el)))).map((el) => controlIn(el, shown)).find((el) => el)
    const scopes = [...(root?.isConnected ? [root] : []), ...(lost ? around.filter((scope) => scope.isConnected) : [])]
    const nearest = (made: boolean) => {
      for (const scope of scopes) {
        const el = marked(scope, made)
        if (el) return el
      }
    }
    const target = nearest(true) ?? (lost && now !== renderer.refocused ? nearest(false) : undefined)
    if (target && target !== deepActive(target.ownerDocument)) takeFocus(target, lost ? { preventScroll: true } : undefined)
  }

  /**
   * Drag gestures on handles marked data-sem-gesture: the nearest component
   * root follows the pointer (a transient view change), and on release one
   * sem-move / sem-resize DOM event carries the result into an RDF event. A "drag" handle
   * carries what it shows to drop targets (src/behaviour/drag.ts).
   *
   * A move says where the box was let go (x, y), how far the pointer was from each edge of the
   * viewport, and how fast it was going then (inlineVelocity, blockVelocity, px/s): the graph
   * decides whether that docks it (c:snapDistance, c:throwTime). A handle marked
   * data-sem-move-size="content" carries its box at the box's own size, floating; any other is
   * pinned to the size it had, so a frame attached to an edge comes away whole.
   */
  private gesture(e: PointerEvent, renderer: DomRenderer, drags: DragHost) {
    const handle = (e.target as Element).closest?.('[data-sem-gesture]') as HTMLElement | null
    // A detachable tab is a button that also tears off (src/behaviour/tear.ts).
    if (handle?.dataset.semGesture === 'tear') return tearGesture(e, handle)
    if (!handle || e.button !== 0 || (e.target as Element).closest('button, input, select, textarea')) return
    if (handle.dataset.semGesture === 'size') return this.sizeGesture(e, handle, renderer)
    if (handle.dataset.semGesture === 'drag') return drags.pointer(e, handle)
    const box = boxOf(handle, renderer)
    if (!box) return
    const kind = handle.dataset.semGesture
    // Where the box is on screen (a theme may centre it with a translate, which the drag drops).
    const rect = box.getBoundingClientRect()
    const target = box
    // A box placed in a container (a canvas's item), not on the screen: its left and top are in the
    // container's padding box, and one in flow comes out of it while dragged.
    const position = kind === 'move' ? target.ownerDocument.defaultView?.getComputedStyle?.(target)?.position : undefined
    const inFlow = position === 'static' || position === 'relative'
    const parent = kind === 'move' && position !== 'fixed' ? (target.offsetParent as HTMLElement | null) : null
    const origin = parent ? parent.getBoundingClientRect() : undefined
    const off = origin && parent ? { x: origin.left + parent.clientLeft - parent.scrollLeft, y: origin.top + parent.clientTop - parent.scrollTop } : { x: 0, y: 0 }
    const start = { x: e.clientX, y: e.clientY, left: rect.left - off.x, top: rect.top - off.y, width: box.offsetWidth, height: box.offsetHeight }
    const natural = kind === 'move' && handle.dataset.semMoveSize === 'content'
    // What the graph says (the renderer's last write); the drag only changes the view until release.
    const original = target.getAttribute('style')
    const edge = target.getAttribute('data-sem-edge')
    // A window torn from a tab can be let go over that tab list again: then the move is onto it.
    const frame = kind === 'move' ? renderer.index.focusOf(renderer.keyOf(box)!) : undefined
    const home = frame ? returnPlaces(this.runtime.store, this.projection.engine.graph, renderer, box, frame) : undefined
    e.preventDefault()
    handle.setPointerCapture?.(e.pointerId)
    // The last moments of the gesture, for its velocity at release.
    const trail: { x: number; y: number; t: number }[] = [{ x: e.clientX, y: e.clientY, t: e.timeStamp }]
    let moved = false
    const move = (m: PointerEvent) => {
      const dx = m.clientX - start.x
      const dy = m.clientY - start.y
      trail.push({ x: m.clientX, y: m.clientY, t: m.timeStamp })
      while (trail.length > 2 && m.timeStamp - trail[0]!.t > 100) trail.shift()
      if (kind === 'move') {
        if (!moved && natural) target.setAttribute('data-sem-edge', 'none')
        moved = true
        const size = natural ? {} : { width: `${start.width}px`, height: `${start.height}px` }
        // Grabbed docked, it comes away at its own size under the pointer, as far into it as it was.
        const width = natural ? target.offsetWidth : start.width
        const height = natural ? target.offsetHeight : start.height
        const left = natural ? m.clientX - off.x - Math.min(start.x - off.x - start.left, width / 2) : start.left + dx
        const top = natural ? m.clientY - off.y - Math.min(start.y - off.y - start.top, height / 2) : start.top + dy
        Object.assign(target.style, { left: `${left}px`, top: `${Math.max(0, top)}px`, right: 'auto', bottom: 'auto', translate: 'none', ...size, ...(inFlow ? { position: 'absolute', margin: '0' } : {}) })
        home?.mark(home.at(m.clientX, m.clientY)?.el)
      } else Object.assign(target.style, { width: `${Math.max(280, start.width + dx)}px`, height: `${Math.max(180, start.height + dy)}px` })
    }
    const up = (u: PointerEvent) => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      let detail: Record<string, number | string> | undefined
      const onto = kind === 'move' && moved && u.type === 'pointerup' ? home?.at(u.clientX, u.clientY) : undefined
      home?.mark(undefined)
      // Let go over the tab list it came from: a move onto it, with no position (the window keeps its own).
      if (onto) detail = { onto: onto.key }
      else if (kind === 'move' && moved && u.type === 'pointerup') {
        // Where the pointer was released, as distances to the viewport's logical edges (for snapping).
        const view = target.ownerDocument.documentElement
        const rtl = target.ownerDocument.defaultView?.getComputedStyle?.(target).direction === 'rtl'
        const fromLeft = u.clientX
        const fromRight = view.clientWidth - u.clientX
        // Its velocity over the last 100 ms (none if it came to rest before it was let go).
        const first = trail[0]!
        const span = u.timeStamp - first.t
        const still = u.timeStamp - trail[trail.length - 1]!.t > 60
        const vx = span > 0 && !still ? ((u.clientX - first.x) / span) * 1000 : 0
        const vy = span > 0 && !still ? ((u.clientY - first.y) / span) * 1000 : 0
        const placed = target.getBoundingClientRect()
        detail = {
          x: natural ? placed.left : target.offsetLeft,
          y: natural ? placed.top : target.offsetTop,
          toStart: rtl ? fromRight : fromLeft,
          toEnd: rtl ? fromLeft : fromRight,
          toTop: u.clientY,
          toBottom: view.clientHeight - u.clientY,
          inlineVelocity: rtl ? -vx : vx,
          blockVelocity: vy,
        }
      } else if (kind !== 'move') detail = { width: target.offsetWidth, height: target.offsetHeight }
      // Back to the graph's state: the reactions decide what the gesture did (moved, snapped
      // to an edge, or nothing), and the renderer shows that.
      if (original === null) target.removeAttribute('style')
      else target.setAttribute('style', original)
      if (edge === null) target.removeAttribute('data-sem-edge')
      else target.setAttribute('data-sem-edge', edge)
      // A press that never moved (or a gesture the browser took over) changes nothing.
      // Made by the handle's own window (a test DOM refuses foreign events).
      const Custom = handle.ownerDocument.defaultView?.CustomEvent ?? CustomEvent
      if (detail) handle.dispatchEvent(new Custom(kind === 'move' ? 'sem-move' : 'sem-resize', { bubbles: true, detail }))
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }

  /**
   * One-axis sizing (data-sem-gesture="size": a separator, a column's edge, a panel's free
   * edge). The handle says what it sizes (data-sem-sizes: "previous" or "next" for a sibling,
   * else a selector for its closest ancestor, else the nearest component root), along which
   * axis (data-sem-axis "x" or "y"), in which direction (data-sem-sign -1 when dragging toward
   * the start grows it) and within which bounds (data-sem-min, data-sem-max, in px, and the
   * sized element's own CSS max-width or max-height). While
   * dragging only the view changes; on release one sem-size DOM event carries the new size
   * and the room there was (the sized element's parent along the axis) into a beh:Size event.
   */
  private sizeGesture(e: PointerEvent, handle: HTMLElement, renderer: DomRenderer) {
    const target = sizedBy(handle, renderer)
    if (!target) return
    const { axis, sign, min, max: said } = sizing(handle)
    const max = Math.min(said, cssMax(target, axis))
    const start = { at: axis === 'x' ? e.clientX : e.clientY, size: measure(target, axis) }
    const original = target.getAttribute('style')
    e.preventDefault()
    handle.setPointerCapture?.(e.pointerId)
    let size = start.size
    const move = (m: PointerEvent) => {
      size = Math.min(max, Math.max(min, start.size + sign * ((axis === 'x' ? m.clientX : m.clientY) - start.at)))
      setSize(target, axis, size)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      if (original === null) target.removeAttribute('style')
      else target.setAttribute('style', original)
      if (size !== start.size) handle.dispatchEvent(sizeEvent(handle, size, extentOf(target, axis)))
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** The control an element stands for when it is to take the focus: itself (a control, or tabindex -1), else its first shown control. */
function controlIn(el: HTMLElement, shown: (el: Element) => boolean): HTMLElement | undefined {
  if (el.matches(FOCUSABLE) || el.getAttribute('tabindex') === '-1') return el
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find(shown)
}

/**
 * The WAI-ARIA dialog pattern's focus, as view state: when a modal overlay (aria-modal="true")
 * opens, the focus moves into it and Tab keeps
 * it there; when it closes, the focus goes back to where it was before it opened, unless something
 * else took it meanwhile (the renderer moving it off a removed panel does not count). Nested modals stack. Nothing here is graph state.
 *
 * Where it lands is the overlay rendering's choice: the first element it marks [autofocus] that is,
 * or holds, a shown control (a dialog marks its body, then its actions: the content's first field,
 * else the first action), else the panel itself.
 *
 * A panel that moves through a collection says where what it shows lives (data-sem-origin on its
 * data-sem-current part: a lightbox's image, in its gallery). Opened from that collection, it gives
 * the focus back to the item it shows when it closes, not the one it opened from; that item may be
 * out of view by then (a grid scrolled past it), so it is brought there. Opened from elsewhere (a
 * button that c:opens it), it gives the focus back to what opened it, as any modal does.
 *
 * The page is not locked under a modal. What opened it may have scrolled away meanwhile: if it was in
 * view on opening it comes back into view, for a focus nobody can see is no use; unless the modal
 * changed the address, when the page is where it was asked to be. If it has gone altogether, a control
 * near where it was takes the focus (unless the address changed: that is another page).
 */
class ModalFocus {
  private readonly open: { panel: HTMLElement; back: Element | null; place: ElementPlace; seen: boolean; address?: string; shows: string | null | undefined }[] = []

  constructor(private readonly renderer: DomRenderer) {}

  private shown = (el: Element) => el.isConnected && !el.closest('[hidden], [inert]') && !this.renderer.inSlot(el)

  private address = () => this.renderer.host.ownerDocument.defaultView?.location?.href

  /** Whether an element is on the screen (a linkedom page has none). */
  private inView(el: Element) {
    const win = el.ownerDocument.defaultView
    const r = el.getBoundingClientRect?.()
    return !!win && !!r && r.bottom > 0 && r.right > 0 && r.top < win.innerHeight && r.left < win.innerWidth
  }

  private showing = (panel: Element) => panel.querySelector('[data-sem-current] [data-sem-origin]')?.getAttribute('data-sem-origin')

  /** The item a closed panel last showed, if it was opened from the collection that item is in (or from nothing). */
  private itemShown(back: Element | null, shows: string | null | undefined): HTMLElement | undefined {
    const doc = this.renderer.host.ownerDocument
    const item = (shows && elementById(this.renderer.host, shows)?.closest<HTMLElement>(FOCUSABLE)) || undefined
    if (!item || !this.shown(item)) return undefined
    return back?.isConnected && back !== doc.body && back.closest('[data-sem-c]') !== item.closest('[data-sem-c]') ? undefined : item
  }

  /** Follow what the last flush opened and closed. */
  settle(): void {
    const doc = this.renderer.host.ownerDocument
    // (What the renderer keeps as bearing the attribute: not a search of the document per patch.)
    const now = (this.renderer.marked('aria-modal') as HTMLElement[]).filter((el) => el.getAttribute('aria-modal') === 'true' && this.shown(el))
    for (let i = this.open.length - 1; i >= 0; i--) {
      const modal = this.open[i]!
      const { panel, back, place, seen, address, shows } = modal
      if (now.includes(panel)) {
        modal.shows = this.showing(panel)
        continue
      }
      this.open.splice(i, 1)
      const active = deepActive(doc)
      // The renderer's guess at a nearby control, when the panel went with the focus in it, is not a choice.
      const lost = !active || active === doc.body || !active.isConnected || panel.contains(active) || active === this.renderer.refocused
      if (!lost) continue
      const item = this.itemShown(back, shows)
      const stayed = address === this.address()
      if (item) item.focus?.()
      else if (back?.isConnected && this.shown(back)) takeFocus(back as HTMLElement, { preventScroll: !seen || !stayed })
      else if (back && !back.isConnected && stayed) this.renderer.focusNear(place)
    }
    for (const panel of now) {
      if (this.open.some((m) => m.panel === panel)) continue
      const back = deepActive(doc)
      this.open.push({ panel, back, place: back ? this.renderer.placeOf(back) : [], seen: !!back && back !== doc.body && this.inView(back), address: this.address(), shows: this.showing(panel) })
      const first = [...panel.querySelectorAll<HTMLElement>('[autofocus]')].filter(this.shown).map((el) => controlIn(el, this.shown)).find((el) => el) ?? panel
      if (!panel.contains(deepActive(doc))) takeFocus(first, { preventScroll: true })
    }
  }

  /** Tab and Shift+Tab cycle through the topmost modal's controls. Returns whether the key was used. */
  tab(k: KeyboardEvent): boolean {
    const top = this.open.at(-1)?.panel
    if (k.key !== 'Tab' || !top || k.altKey || k.ctrlKey || k.metaKey || !this.shown(top)) return false
    const parts = [...top.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(this.shown)
    const active = deepActive(top.ownerDocument)
    if (!parts.length) return top.focus?.(), true
    const at = parts.indexOf(active as HTMLElement)
    if (at < 0) return takeFocus(parts[0]!), true
    if (k.shiftKey && at === 0) return takeFocus(parts.at(-1)!), true
    if (!k.shiftKey && at === parts.length - 1) return takeFocus(parts[0]!), true
    return false
  }
}

/** The component root a gesture handle belongs to (the nearest element that renders a focus). */
function boxOf(handle: HTMLElement, renderer: DomRenderer): HTMLElement | null {
  let box: HTMLElement | null = handle
  while (box && !(renderer.keyOf(box) && renderer.index.focusOf(renderer.keyOf(box)!))) box = box.parentElement
  return box
}

// --- moving by key (move handles) -------------------------------------------------------------------

/** The edge each arrow key heads for, by writing direction. */
const ARROW_EDGES: Record<string, { ltr: string; rtl: string }> = {
  ArrowUp: { ltr: 'top', rtl: 'top' },
  ArrowDown: { ltr: 'bottom', rtl: 'bottom' },
  ArrowLeft: { ltr: 'start', rtl: 'end' },
  ArrowRight: { ltr: 'end', rtl: 'start' },
}
const OPPOSITE: Record<string, string> = { top: 'bottom', bottom: 'top', start: 'end', end: 'start' }

/**
 * Arrow keys on a focused move handle (data-sem-gesture="move" that takes focus): 16 px a press
 * (64 with Shift), kept on screen, committed like a drag with one sem-move event that says where
 * the box is and how far it now is from the edge it moved towards, so the graph docks it there once
 * it is within reach (c:snapDistance). Docked, the arrow away from its edge takes it off (a move
 * with no position: it floats where it last floated); the others do nothing. Returns whether the
 * key was used.
 */
export function moveByKey(k: KeyboardEvent, renderer: DomRenderer): boolean {
  const handle = (originOf(k) as Element | null)?.closest?.('[data-sem-gesture="move"]') as HTMLElement | null
  const heading = ARROW_EDGES[k.key]
  if (!handle || !heading || !handle.hasAttribute('tabindex') || !renderer.host.contains(handle) || k.altKey || k.ctrlKey || k.metaKey) return false
  const box = boxOf(handle, renderer)
  if (!box) return false
  const doc = box.ownerDocument
  const rtl = doc.defaultView?.getComputedStyle?.(box)?.direction === 'rtl'
  const towards = rtl ? heading.rtl : heading.ltr
  const edge = box.getAttribute('data-sem-edge')
  const send = (detail: Record<string, number>) => handle.dispatchEvent(new (doc.defaultView?.CustomEvent ?? CustomEvent)('sem-move', { bubbles: true, detail }))
  if (edge && edge !== 'none') {
    if (towards === OPPOSITE[edge]) send({})
    return true
  }
  const view = doc.documentElement
  const r = box.getBoundingClientRect()
  const step = k.shiftKey ? 64 : 16
  const dx = k.key === 'ArrowLeft' ? -step : k.key === 'ArrowRight' ? step : 0
  const dy = k.key === 'ArrowUp' ? -step : k.key === 'ArrowDown' ? step : 0
  const left = Math.max(0, Math.min(view.clientWidth - r.width, r.left + dx))
  const top = Math.max(0, Math.min(view.clientHeight - r.height, r.top + dy))
  const away = { top, bottom: view.clientHeight - (top + r.height), start: rtl ? view.clientWidth - (left + r.width) : left, end: rtl ? left : view.clientWidth - (left + r.width) }
  const name = { top: 'toTop', bottom: 'toBottom', start: 'toStart', end: 'toEnd' }[towards]!
  send({ x: left, y: top, [name]: away[towards as keyof typeof away] })
  return true
}

// --- one-axis sizing (separators) ------------------------------------------------------------------

/** The element a size handle sizes (see EventBus.sizeGesture). */
export function sizedBy(handle: HTMLElement, renderer: DomRenderer): HTMLElement | null {
  const sizes = handle.dataset.semSizes
  if (sizes === 'previous') return handle.previousElementSibling as HTMLElement | null
  if (sizes === 'next') return handle.nextElementSibling as HTMLElement | null
  if (sizes) return handle.closest(sizes) as HTMLElement | null
  let box: HTMLElement | null = handle
  while (box && !(renderer.keyOf(box) && renderer.index.focusOf(renderer.keyOf(box)!))) box = box.parentElement
  return box
}

/**
 * A handle's axis, direction and bounds. Its sign is said in the inline direction (toward the end
 * grows, unless -1), so along x it turns around where the text runs right to left.
 */
function sizing(handle: HTMLElement) {
  const n = (v: string | undefined, fallback: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : fallback)
  const axis = handle.dataset.semAxis === 'y' ? ('y' as const) : ('x' as const)
  const sign = n(handle.dataset.semSign, 1) < 0 ? -1 : 1
  return {
    axis,
    sign: axis === 'x' && rtl(handle) ? -sign : sign,
    min: n(handle.dataset.semMin, 0),
    max: n(handle.dataset.semMax, Infinity),
    step: n(handle.dataset.semStep, 16),
  }
}

const rtl = (el: HTMLElement) => computed(el)?.direction === 'rtl'

/** A box's size as laid out: a transform (a frame scaling in) does not change what it is. */
export const measure = (el: HTMLElement, axis: 'x' | 'y') => {
  const laidOut = axis === 'x' ? el.offsetWidth : el.offsetHeight
  if (laidOut) return laidOut
  const r = el.getBoundingClientRect?.()
  return (axis === 'x' ? r?.width : r?.height) || 0
}
/** The room there is along an axis: the viewport for a fixed box, whose parent does not hold it, else its parent. */
const extentOf = (el: HTMLElement, axis: 'x' | 'y') => {
  if (computed(el)?.position === 'fixed') {
    const view = el.ownerDocument.documentElement
    return axis === 'x' ? view.clientWidth : view.clientHeight
  }
  return el.parentElement ? measure(el.parentElement, axis) : 0
}

const computed = (el: HTMLElement) => {
  try {
    return el.ownerDocument.defaultView?.getComputedStyle(el)
  } catch {
    return undefined
  }
}

/** The most a theme lets a box be along an axis, where it resolves to px (a percentage does not). */
export const cssMax = (el: HTMLElement, axis: 'x' | 'y') => {
  const max = computed(el)?.[axis === 'x' ? 'maxWidth' : 'maxHeight']
  return max?.endsWith('px') ? parseFloat(max) : Infinity
}

/** The sem-size DOM event, made by the handle's own window (a test DOM refuses foreign events). */
const sizeEvent = (handle: HTMLElement, size: number, extent: number) =>
  new (handle.ownerDocument.defaultView?.CustomEvent ?? CustomEvent)('sem-size', { bubbles: true, detail: { size, extent } })

/**
 * The transient view of a size being dragged: pinned along its axis (flex items too; a table cell,
 * whose width is only a preference in a table laid out by its content, by its minimum as well).
 */
function setSize(el: HTMLElement, axis: 'x' | 'y', size: number) {
  Object.assign(el.style, axis === 'x' ? { width: `${size}px`, flex: `0 0 ${size}px` } : { height: `${size}px`, flex: `0 0 ${size}px` })
  if (axis === 'x' && (el.localName === 'td' || el.localName === 'th')) el.style.minWidth = `${size}px`
}

/**
 * Arrow keys on a focused size handle (role=separator): a step along its axis (data-sem-step,
 * 16px by default), Home and End to its bounds. Commits like a drag, with one sem-size event.
 * Returns whether the key was used.
 */
export function sizeByKey(k: KeyboardEvent, renderer: DomRenderer): boolean {
  const handle = (originOf(k) as Element | null)?.closest?.('[data-sem-gesture="size"]') as HTMLElement | null
  if (!handle || !renderer.host.contains(handle) || k.altKey || k.ctrlKey || k.metaKey) return false
  const { axis, sign, min, max: said, step } = sizing(handle)
  const forward = axis === 'x' ? 'ArrowRight' : 'ArrowDown'
  const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
  if (![forward, back, 'Home', 'End'].includes(k.key)) return false
  const target = sizedBy(handle, renderer)
  if (!target) return false
  const max = Math.min(said, cssMax(target, axis))
  const current = measure(target, axis)
  const size =
    k.key === 'Home' ? min : k.key === 'End' ? (Number.isFinite(max) ? max : current) : Math.min(max, Math.max(min, current + sign * (k.key === forward ? step : -step)))
  if (size !== current) handle.dispatchEvent(sizeEvent(handle, size, extentOf(target, axis)))
  return true
}
