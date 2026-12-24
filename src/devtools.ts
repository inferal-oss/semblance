// What a page shows to Semblance DevTools (packages/devtools, #724): a registry of the runtimes on it.
//
// An app that opts in (mount({ devtools: true }), or exposeToDevtools for a host without mount) is
// in the registry until it ends. The registry holds the app's own objects and does nothing itself:
// no listener, no copy, no message. The extension's agent, which the panel evaluates in the page,
// reads it. Versioned, since a page and the extension are released apart.
import type { EventBus } from './behaviour/events.ts'
import type { DomRenderer } from './render/dom.ts'
import type { Projection, Runtime } from './runtime.ts'

/** Where the registry is on globalThis: a registered symbol, the same for every copy of Semblance on the page. */
export const DEVTOOLS_REGISTRY = Symbol.for('semblance.devtools')

/** What the agent may rely on of an InspectedApp; raised when that changes incompatibly. */
export const DEVTOOLS_PROTOCOL = 1

/** An app as the tools reach it. */
export interface InspectedApp {
  /** The root component's IRI. */
  root: string
  runtime: Runtime
  projection: Projection
  renderer: DomRenderer
  bus: EventBus
  /** Patch the DOM with what changed (after a change made from the tools). */
  flush(): void
}

export interface DevtoolsRegistry {
  protocol: number
  /** The apps that are live, by an id of their own on this page. */
  apps: Map<number, InspectedApp>
  /** The id the next app gets. */
  next: number
}

/** Put an app in the page's registry. Returns what takes it out again; the runtime ending does too. */
export function exposeToDevtools(app: InspectedApp): () => void {
  const at = globalThis as { [DEVTOOLS_REGISTRY]?: DevtoolsRegistry }
  const registry = (at[DEVTOOLS_REGISTRY] ??= { protocol: DEVTOOLS_PROTOCOL, apps: new Map(), next: 1 })
  const id = registry.next++
  registry.apps.set(id, app)
  const unend = app.runtime.onEnd(() => void registry.apps.delete(id))
  return () => {
    unend()
    registry.apps.delete(id)
  }
}
