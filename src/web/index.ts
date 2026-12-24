// The browser entry: load a store (only the chosen store's WASM is fetched), render into the DOM,
// or mount a component graph in one call.

export { createStore, hasStore, initWeb, loadStore, loadStoreWithOntology, ontologySources, type JellyOntology, type PageOntology, type StoreKind } from './load.ts'
export { addEngine } from './engine.ts'
export type { EngineBuild, EngineKind } from '../store/engine-build.ts'
export { DomRenderer } from '../render/dom.ts'
export { DEVTOOLS_PROTOCOL, DEVTOOLS_REGISTRY, exposeToDevtools, type DevtoolsRegistry, type InspectedApp } from '../devtools.ts'
export { isApple, markPlatform, PLATFORM_ATTRIBUTE } from './platform.ts'
export { scriptURL, TRUSTED_TYPES_POLICY } from './trusted-types.ts'
export { DEFAULT_LAYERS, mount, type MountedApp, type MountOptions } from './mount.ts'
export { browserFragments } from './fragments.ts'
export { attachConnectors, type ConnectorHost } from './connectors.ts'
export { attachSnaps, type SnapHost } from './snap.ts'
export { attachLightboxes, type LightboxHost } from './lightbox.ts'
// What on the page Semblance did not make (docs/UNMANAGED.md): the finder and its Tools effect.
export { attachUnmanaged, surveyUnmanaged, unmanagedElements, type UnmanagedCategory, type UnmanagedFinding, type UnmanagedHost, type UnmanagedOptions, type UnmanagedSurvey } from './unmanaged.ts'
