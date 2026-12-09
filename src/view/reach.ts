// Which views a change can reach (docs/IVM.md §13): the views indexed by what they read, so a tick
// visits only the views its change reaches, not every view for every changed triple. A view is
// filed under the node whose triples define it (its node, its window, the query an instance runs),
// the predicates its plan reads, and the predicates its parameters read. A template's instances
// (iv:targets, iv:perReferrer) are filed once, under their template: a change reaching the template
// is routed to the foci it can touch (ViewRuntime.routeHit), and only their instances step. A view
// that cannot be routed (a window, a query that reads any predicate, one maintained while a
// component is shown) is visited every tick.
import type { MaintainedView } from './runtime.ts'

/** What a view was filed under, to take it out again. */
export interface Filed {
  nodes: string[]
  predicates: string[] | 'any'
  params: string[]
  routable: boolean
  always: boolean
}

const ANY = ''

function put<K, V>(m: Map<K, Set<V>>, k: K, v: V) {
  let s = m.get(k)
  if (!s) m.set(k, (s = new Set()))
  s.add(v)
}

function take<K, V>(m: Map<K, Set<V>>, k: K, v: V) {
  const s = m.get(k)
  if (!s) return
  s.delete(v)
  if (!s.size) m.delete(k)
}

export class ViewIndex {
  /** Views by the nodes whose triples define them: the view node (a template, for instances), iv:window, the query an instance runs. */
  readonly byNode = new Map<string, Set<MaintainedView>>()
  /** Views by their view node alone (a template's instances, or the view itself). */
  readonly byDefNode = new Map<string, Set<MaintainedView>>()
  /** Views every tick visits. */
  readonly always = new Set<MaintainedView>()
  /** Views (not routed instances) by the predicates their plans read. */
  readonly byPredicate = new Map<string, Set<MaintainedView>>()
  /** Routed instances: template -> focus -> instance. */
  readonly instances = new Map<string, Map<string, MaintainedView>>()
  /** Templates with routed instances by the predicates the instances read ('' any), with how many instances read each. */
  readonly templates = new Map<string, Map<string, number>>()
  /** The same two for the views that read other views' output or what rules derive (iv:reads): only they see what is written during a tick. */
  readonly readerByPredicate = new Map<string, Set<MaintainedView>>()
  readonly readerTemplates = new Map<string, Map<string, number>>()
  /** Views with parameters, by the predicates the parameters read ('' any). */
  readonly params = new Map<string, Set<MaintainedView>>()
  /** Views with a window (an expiry to schedule). */
  readonly timed = new Set<MaintainedView>()
  /** Views run on request. */
  readonly onRequest = new Set<MaintainedView>()

  /** File a view: `predicates` its plan reads, `routable` whether a template's router can route to it. */
  add(v: MaintainedView, predicates: string[] | 'any', routable: boolean, timed: boolean): void {
    const nodes = [...new Set([v.def.node, v.window, v.def.query].filter((x): x is string => !!x))]
    const params = [...new Set(v.params.flatMap((p) => (p.predicates === 'any' ? [ANY] : p.predicates)))]
    // Maintained while a component (or a class's instance) is shown, other than its own focus: checked every tick.
    const always = !routable && (predicates === 'any' || timed || !!v.window || !!v.def.query || !!(v.whileShown && !v.def.focus))
    const filed: Filed = { nodes, predicates, params, routable, always }
    v.filed = filed
    for (const n of nodes) put(this.byNode, n, v)
    put(this.byDefNode, v.def.node, v)
    for (const p of params) put(this.params, p, v)
    if (timed) this.timed.add(v)
    if (v.onRequest) this.onRequest.add(v)
    if (routable) {
      let inst = this.instances.get(v.def.node)
      if (!inst) this.instances.set(v.def.node, (inst = new Map()))
      inst.set(v.def.focus!, v)
      for (const m of this.templateMaps(v)) {
        for (const p of predicates === 'any' ? [ANY] : predicates) {
          let tpls = m.get(p)
          if (!tpls) m.set(p, (tpls = new Map()))
          tpls.set(v.def.node, (tpls.get(v.def.node) ?? 0) + 1)
        }
      }
    } else if (always) this.always.add(v)
    else for (const m of this.viewMaps(v)) for (const p of predicates as string[]) put(m, p, v)
  }

  private reader = (v: MaintainedView) => v.readsViews || v.readsDerived
  private templateMaps = (v: MaintainedView) => (this.reader(v) ? [this.templates, this.readerTemplates] : [this.templates])
  private viewMaps = (v: MaintainedView) => (this.reader(v) ? [this.byPredicate, this.readerByPredicate] : [this.byPredicate])

  remove(v: MaintainedView): void {
    const filed = v.filed
    if (!filed) return
    v.filed = undefined
    for (const n of filed.nodes) take(this.byNode, n, v)
    take(this.byDefNode, v.def.node, v)
    for (const p of filed.params) take(this.params, p, v)
    this.timed.delete(v)
    this.onRequest.delete(v)
    this.always.delete(v)
    if (filed.routable) {
      const inst = this.instances.get(v.def.node)
      if (inst?.get(v.def.focus!) === v) inst.delete(v.def.focus!)
      if (inst && !inst.size) this.instances.delete(v.def.node)
      for (const m of [this.templates, this.readerTemplates]) {
        for (const p of filed.predicates === 'any' ? [ANY] : filed.predicates) {
          const tpls = m.get(p)
          if (!tpls?.has(v.def.node)) continue
          const n = tpls.get(v.def.node)! - 1
          if (n) tpls.set(v.def.node, n)
          else tpls.delete(v.def.node)
          if (!tpls.size) m.delete(p)
        }
      }
    } else if (filed.predicates !== 'any') for (const p of filed.predicates) take(this.byPredicate, p, v), take(this.readerByPredicate, p, v)
  }

  /** Views (not routed instances) whose plans read a predicate, and templates whose instances do, among `predicates`; `readers`: of the views that read views alone. */
  reached(predicates: Iterable<string>, views: (v: MaintainedView) => void, templates: (tpl: string) => void, readers = false): void {
    const byPredicate = readers ? this.readerByPredicate : this.byPredicate
    const byTemplate = readers ? this.readerTemplates : this.templates
    for (const p of predicates) {
      for (const v of byPredicate.get(p) ?? []) views(v)
      for (const tpl of byTemplate.get(p)?.keys() ?? []) templates(tpl)
    }
    for (const tpl of byTemplate.get(ANY)?.keys() ?? []) templates(tpl)
  }

  /** Views whose parameters read one of `predicates` (or anything). */
  retunable(predicates: Iterable<string>): Set<MaintainedView> {
    const out = new Set<MaintainedView>(this.params.get(ANY) ?? [])
    for (const p of predicates) for (const v of this.params.get(p) ?? []) out.add(v)
    return out
  }
}

/** A queue of views in step order (their `pos`), each at most once. */
export class StepQueue {
  private heap: MaintainedView[] = []
  private queued = new Set<MaintainedView>()

  get size(): number {
    return this.heap.length
  }

  push(v: MaintainedView): void {
    if (this.queued.has(v)) return
    this.queued.add(v)
    const h = this.heap
    let i = h.push(v) - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (h[parent]!.pos <= v.pos) break
      h[i] = h[parent]!
      i = parent
    }
    h[i] = v
  }

  pop(): MaintainedView | undefined {
    const h = this.heap
    const top = h[0]
    if (!top) return undefined
    const last = h.pop()!
    if (h.length) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        if (l >= h.length) break
        const r = l + 1
        const c = r < h.length && h[r]!.pos < h[l]!.pos ? r : l
        if (h[c]!.pos >= last.pos) break
        h[i] = h[c]!
        i = c
      }
      h[i] = last
    }
    return top
  }
}
