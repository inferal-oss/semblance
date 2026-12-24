// @semblance-dev/semblance: the runtime, its engine and the RDF/HTML it keeps, independent of
// where it runs. Load a store with `@semblance-dev/semblance/web` (browser, Vite) or
// `@semblance-dev/semblance/node`, then project it here.
//
// Everything exported here is public API (docs/RELEASING.md says what a breaking change is). The
// namespaces include the ones a host renderer or island reads: RND (the RDF/HTML a projection writes
// into the HtmlIndex), EXT (islands' inputs and outputs) and RENDERED_GRAPH (where RenderedState
// writes what the page shows). HtmlIndex is what every HostRenderer and DomRenderer is given.

export { Runtime, type Projection } from './runtime.ts'
export type { EngineOptions, EngineStats } from './engine/engine.ts'
export type { FnRule, RuleContext } from './engine/context.ts'
export type { GraphStore, Factory, FetchPolicy, QueryAnswer, QueryOptions, Remote } from './store/types.ts'
export { configureFetching } from './store/types.ts'
export { type Delta, emptyDelta, mint } from './rdf.ts'
export { NS, SEM, MOD, C, STY, BEH, A11Y, VAL, KEY, ANN, ST, L10N, DND, CLIP, EXT, RND, RENDERED_GRAPH, SPARQL_PREFIXES } from './ns.ts'
export { HtmlIndex, type HNode } from './render/html-index.ts'
export { HOST_ELEMENT, hostedBy, type HostAdapter, type HostContext, type HostMount, type HostRenderer } from './render/hosts.ts'
export { toHTML, toIndentedHTML, toText } from './render/serialize.ts'
export { markdownText, toMarkdown, type MarkdownOptions } from './render/markdown.ts'
export { compileStyles } from './style/compile.ts'
export { EventBus, type Handled, type ReactionContext, type ReactionFn, type Turn } from './behaviour/events.ts'
export { Persistence, memoryBackend, webStorageBackend, indexedDbBackend, type Backend } from './persistence.ts'
export { memoryPages, webLockPages, type OpenPages } from './pages.ts'
export { Retention, RetainedStream, logStream, type OffloadBackend, type RetentionOptions, type StreamHost } from './retention/offload.ts'
export { StreamRetention, policiesOf, type Policy, type Member, type Expiry } from './retention/policy.ts'
export { MemoryPressure, measure, type Level, type OnRetention, type PressureReport, type RetentionAnswer, type Sample } from './retention/pressure.ts'
export { RemoteSources, httpTransport, type Endpoint, type RemoteSourcesOptions, type SourceTransport } from './remote.ts'
export { concerns, fromNTriples, JELLY_MEDIA_TYPE, JellyEventWriter, jellySourceEvents, serverSentEvents, statementsOf, toNTriples, type DeltaMessage, type Pattern, type Snapshot, type SourceEvent, type WriteRequest, type WriteResult } from './source-protocol.ts'
export { FrameSplitter, frames, JellyError, JellyReader, readJelly, type JellyFactory, type JellySink, type StreamOptions } from './jelly/decode.ts'
export { delimit, JellyWriter, writeJelly, type JellyWriterOptions } from './jelly/encode.ts'
export { dumpJellyStream, loadJellyStream, type JellyDumpOptions, type JellyStoreReader } from './jelly/store.ts'
export { Navigation, rendererReveal, windowScroll, type NavigationOptions, type ScrollLike, type ScrollOffset } from './navigation.ts'
export { Clipboard, type ClipboardLike, type ClipboardOptions } from './clipboard.ts'
export { type FileLike, Files, type FilesOptions, type Picker, type PickOptions, type UploadContext, type Uploader, xhrSend } from './files.ts'
export { Fullscreen, type FullscreenOptions } from './fullscreen.ts'
export { decodeThumbnail, type FileStoreBackend, indexedDbFileStore, type KeptFile, memoryFileStore, PREVIEW_SIZE, type Thumbnailer, workerThumbnails } from './file-store.ts'
export { RenderedState, domLayout, stateOf, type RenderedLayout, type RenderedOptions } from './rendered.ts'
export { Scheduler } from './behaviour/schedule.ts'
export { Islands, applyInputs, customElementAdapter, widgetAdapter, inputValue, classesOf, outputsOf, emitOutput, type OutputBinding, type IslandAdapter, type IslandContext, type IslandHandle, type IslandsOptions, type Input, type Widget, type WidgetLike } from './foreign.ts'
// For function rules (FnRule): read a graph as the SPARQL rules do, so a function twin keeps parity.
// textOf picks a text in the viewer's languages; labelOf what to call a node; rdfList an RDF
// list's members; namedList its named members.
export { labelOf, text as textOf, rdfList, nodes as namedList } from './components/util.ts'
