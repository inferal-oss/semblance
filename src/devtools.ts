// What a page shows to Semblance DevTools (packages/devtools, #724): a registry of the runtimes on it.
//
// An app mounted in a build that is not a production one, or with mount({ devtools: true }), is in the
// registry until it ends (exposeToDevtools for a host without mount). The registry holds the app's own objects and does nothing itself:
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
  /** What is visible on the page that Semblance did not make (src/web/unmanaged.ts, loaded when first asked). */
  survey?: () => Promise<SurveyedFinding[]>
}

/** A visible element no rendering made, and what allows it. */
export interface SurveyedFinding {
  element: Element
  category: string
  reason: string
  path: string
  /** How many visible elements are in it. */
  elements: number
  /** The component it is nearest to. */
  near?: string
  allowed?: string
}

export interface DevtoolsRegistry {
  protocol: number
  /** The apps that are live, by an id of their own on this page. */
  apps: Map<number, InspectedApp>
  /** The id the next app gets. */
  next: number
}

/**
 * Whether this is a build for development: apps are exposed by default there, and only there. Bundlers
 * write process.env.NODE_ENV in place; a page without one has no process, and counts as production.
 */
export function developmentBuild(): boolean {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

/** Put an app in the page's registry. Returns what takes it out again; the runtime ending does too. */
export function exposeToDevtools(app: InspectedApp): () => void {
  const at = globalThis as { [DEVTOOLS_REGISTRY]?: DevtoolsRegistry }
  const registry = (at[DEVTOOLS_REGISTRY] ??= { protocol: DEVTOOLS_PROTOCOL, apps: new Map(), next: 1 })
  const id = registry.next++
  registry.apps.set(id, { survey: () => surveyed(app), ...app })
  const unend = app.runtime.onEnd(() => void registry.apps.delete(id))
  return () => {
    unend()
    registry.apps.delete(id)
  }
}

async function surveyed(app: InspectedApp): Promise<SurveyedFinding[]> {
  const { exceptionFor, readAllowed, surveyUnmanaged } = await import('./web/unmanaged.ts')
  const allowed = readAllowed(app.runtime.store)
  return surveyUnmanaged(app.renderer.host.ownerDocument).findings.map((f) => {
    const exception = exceptionFor(f, allowed.exceptions)
    return {
      element: f.element,
      category: f.category,
      reason: f.reason,
      path: f.path,
      elements: f.elements,
      near: f.near && f.near.renderer === app.renderer ? app.projection.index.focusOf(f.near.key) : undefined,
      allowed: exception ? (exception.label ?? exception.iri) : allowed.categories.has(f.category) ? 'its kind' : undefined,
    }
  })
}
