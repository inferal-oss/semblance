// The Vite plugin's module (src/node/vite.ts, docs/SUBSET.md): the part of Semblance's ontology a
// site's graphs use (Site.subset), as a Jelly file fetched as the module is imported, for mount's
// `ontology`; undefined when it ships whole.
// An app outside this repository references it: /// <reference types="@semblance-dev/semblance/virtual" />
declare module 'virtual:semblance/ontology' {
  const ontology: import('@semblance-dev/semblance/web').JellyOntology | undefined
  export default ontology
}
