// What runs in the inspected page: the panel sends this function's source there and evaluates it.
//
// So it refers to nothing outside itself (types aside), and answers only in JSON. It reads the
// registry (src/devtools.ts), keeps the latest turns of each app, and writes nothing into any graph.
import type { InspectedApp } from '../../../src/devtools.ts'
import type { Turn } from '../../../src/behaviour/events.ts'

export interface AppInfo {
  id: number
  root: string
  /** Goes up when the page was patched: the components may differ from the last tree. */
  revision: number
  /** Whether its version of Semblance reports interactions (EventBus.onTurn). */
  interactions: boolean
}
export interface TurnRecord extends Turn {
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
}
export interface ComponentNode {
  iri: string
  /** The class it is of, and its label, when the graph says. */
  type?: string
  label?: string
  /** The index of its parent in the list; the first has none. */
  parent?: number
}
export interface Statement {
  predicate: string
  value: string
  kind: 'iri' | 'blank' | 'literal'
  language?: string
  datatype?: string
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
}

/** Raised with every change of the agent, so a page holding an older one gets this one. */
export const AGENT_VERSION = '2'

export function agent(version: string): Agent | null {
  type Registry = { protocol: number; apps: Map<number, InspectedApp>; agent?: Agent & { stop(): void } }
  const registry = (globalThis as Record<symbol, unknown>)[Symbol.for('semblance.devtools')] as Registry | undefined
  if (!registry) return null
  if (registry.agent?.version === version) return registry.agent
  registry.agent?.stop()

  const KEPT = 500
  const TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
  const LABELS = ['https://semblance.dev/ns/component#label', 'http://www.w3.org/2000/01/rdf-schema#label']
  const session = Date.now().toString(36) + Math.random().toString(36).slice(2)
  const watched = new Map<number, { app: InspectedApp; revision: number; stop: () => void }>()
  const turns: TurnRecord[] = []
  let sequence = 0
  let outline: HTMLElement | undefined

  /** Follow the apps that came, let go of those that went. */
  const watch = () => {
    for (const [id, w] of watched) if (registry.apps.get(id) !== w.app) w.stop(), watched.delete(id)
    for (const [id, app] of registry.apps) {
      if (watched.has(id)) continue
      // An app found by the debugger may be of a version that has no onTurn.
      const offTurn = app.bus.onTurn?.((t) => {
        turns.push({ ...t, app: id, sequence: ++sequence, at: Date.now() })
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

  const it: Agent & { stop(): void } = {
    version,
    poll(after) {
      watch()
      return {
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
        const o = q.object
        if (o.termType !== 'Literal') return { predicate: q.predicate.value, value: o.value, kind: o.termType === 'NamedNode' ? ('iri' as const) : ('blank' as const) }
        return { predicate: q.predicate.value, value: o.value, kind: 'literal' as const, language: o.language || undefined, datatype: o.datatype.value }
      })
    },
    locate(el) {
      for (let n = el as Node | null; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) {
        if (n.nodeType !== 1) continue
        for (const [id, app] of registry.apps) {
          const iri = componentAt(app, n as Element)
          if (iri !== undefined) return { app: id, iri }
        }
      }
      return null
    },
    element: elementOf,
    highlight(id, iri) {
      outline?.remove()
      outline = undefined
      const el = iri === undefined ? undefined : elementOf(id, iri)
      if (!el) return
      const r = el.getBoundingClientRect()
      outline = el.ownerDocument.createElement('div')
      outline.setAttribute('aria-hidden', 'true')
      outline.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid #7c6cff;background:#7c6cff22;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`
      el.ownerDocument.documentElement.append(outline)
    },
    stop() {
      for (const w of watched.values()) w.stop()
      watched.clear()
      outline?.remove()
    },
  }
  registry.agent = it
  watch()
  return it
}
