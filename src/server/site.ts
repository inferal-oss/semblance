// A site: what a server or a static build needs to render an app's pages as its client renders
// them first (docs/SSR.md). An app describes itself once (semblance.config.ts) and the build
// (`semblance build`, the Vite plugin), the request handler (`semblance serve`) and renderSite
// all use it.
import type { FnRule } from '../engine/context.ts'
import type { HostRenderer } from '../render/hosts.ts'
import type { FetchPolicy, GraphStore } from '../store/types.ts'
import type { SubsetOptions } from '../subset.ts'
import type { CspOptions } from './csp.ts'

export interface Site {
  /** The component the client mounts: the root of the projection. */
  root: string
  /**
   * The app's Turtle (the framework's ontology comes with every store): a list, or graphs by name
   * (in load order), of which each page names those its client loads first (pageGraphs).
   */
  graphs(): string[] | Record<string, string> | Promise<string[] | Record<string, string>>
  /**
   * After the store is loaded, before the address is read (data the host records; `single`: one
   * self-contained file; `graphs`: the named graphs loaded, when not all of them are).
   */
  setup?(store: GraphStore, ctx: { single: boolean; graphs?: ReadonlySet<string> }): void
  /**
   * Record in each page the graphs its client needs to render it first (`ontology/<file>` and the
   * names `graphs` gives), checked against the page rendered with all of them (src/server/page-graphs.ts):
   * its client loads those, takes the page over, and loads the rest as what is shown needs it
   * (src/web/page-graphs.ts; what reads the whole app declares `ret:needs ret:AllGraphs`).
   */
  pageGraphs?: {
    /** The graphs every page's client loads first anyway (bundled with it). */
    always?: string[]
  }
  /** After the address is read, before the first projection: what the client writes there too. */
  prepare?(store: GraphStore): void
  /** The layers the client enables (DEFAULT_LAYERS otherwise). */
  layers?(store: GraphStore): Iterable<string>
  prefer?: 'sparql' | 'function'
  functions?: Record<string, FnRule>
  /** A component library that draws hosted components (docs/HOSTED.md): the same the client mounts with. */
  hosts?: HostRenderer
  /** What the client sets on <html> from the graph, besides lang and dir. */
  documentAttributes?(store: GraphStore): Record<string, string>
  /** The addresses to render beforehand: the navigation model's (routesOf) by default; this may change them. */
  routes?(found: string[]): string[]
  /**
   * Ship only the part of the framework's ontology the app's graphs use (docs/SUBSET.md): the
   * server renders from it, and the client loads it in place of the whole (the Vite plugin's
   * `virtual:semblance/ontology`, mount's `ontology`). `classes`: classes the host makes instances
   * of itself, beyond those the graphs reach.
   */
  subset?: boolean | SubsetOptions
  /** The store kind (Semblance's WASM engine by default). */
  store?: 'wat' | 'rust' | 'oxigraph' | 'hybrid'
  /**
   * What the server's stores may fetch for SPARQL SERVICE and LOAD, through `store.query` and
   * `store.update` (docs/FETCHING.md; default: nothing). Rendering never fetches: rules are
   * synchronous. The client sets its own policy where it mounts (mount's `fetchPolicy`).
   */
  fetchPolicy?: FetchPolicy
  /** The mount element's id in the page (default "app"). */
  mount?: string
  /**
   * Give every page the recommended Content-Security-Policy (src/server/csp.ts, docs/SAFETY.md), in
   * a <meta>: true, or the origins and Trusted Types policies the client adds.
   */
  csp?: CspOptions | true
}

/** Type a site description (semblance.config.ts: export default defineSite({...})). */
export function defineSite(site: Site): Site {
  return site
}
