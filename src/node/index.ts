// The Node entry: stores for tests and tools, and server-side rendering (docs/SSR.md): a site
// rendered per request (createHandler, listen) or beforehand (buildSite; the Vite plugin in
// src/node/vite.ts; `semblance build`).
//
// The store loaders have the same signatures as './web' (loadStore, loadStoreWithOntology). They are
// synchronous: a kind's WebAssembly is ready once this module is imported (in the browser, once
// initWeb has run), and stores are made inside synchronous paths (a request's page, a graph that
// arrives). './views' has neither an ontology nor an init step, so its openStore readies and makes a
// store in one asynchronous call.

export { appOntology, createStore, loadStore, loadStoreWithOntology, ontologySources, type StoreKind } from './load.ts'
export { ontologySubset, type Subset, type SubsetOptions } from '../subset.ts'
export { buildSite, createHandler, listen, loadSite, renderSite, siteOntology, siteRenderer, siteRoutes, siteStore, type BuildOptions, type HandlerOptions, type RenderSiteOptions } from './site.ts'
export { semblance, type SemblancePluginOptions } from './vite.ts'
export { SourceServer, type SourceServerOptions } from './source-server.ts'
// Server-side rendering is './server' (platform-neutral), all of it here too: a Node program needs
// one import. The same functions, not copies.
export * from '../server/index.ts'
