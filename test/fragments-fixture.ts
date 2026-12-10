// A fragmented collection for tests (docs/RETENTION.md §9): a chat of members of 4 or 5 triples each, a window
// of 20 over it, a summary of unread messages, and optionally a whole reader (a total) and a whole reaction.
import type { Quad } from '@rdfjs/types'
import { loadStore } from '../src/node/load.ts'
import { MOD, NS, RETENTION_GRAPH } from '../src/ns.ts'
import { memoryBackend, type Backend } from '../src/persistence.ts'
import { Runtime } from '../src/runtime.ts'
import { SCREEN_LAYERS } from './helpers.ts'

export const C = 'urn:ex:chat'
export const EX = 'urn:ex:'
export const RET = NS.ret
export const MEMBER = NS.tree + 'member'

export const app = (opts: { total?: boolean; reaction?: boolean } = {}) => `
@prefix sem: <https://semblance.dev/ns/core#> .
@prefix ret: <${RET}> .
@prefix beh: <https://semblance.dev/ns/behaviour#> .
@prefix c: <https://semblance.dev/ns/component#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix ex: <${EX}> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:prefixes sh:declare [ sh:prefix "ex" ; sh:namespace "${EX}"^^xsd:anyURI ] .
<${C}> a ret:Fragmented ; ret:fragmentBy ex:at ; ret:fragmentTriples 100 ; ret:follows ex:replyTo ; ret:summary ex:Unread .
ex:Unread a ret:Summary ; ret:construct """CONSTRUCT { ?fragment ex:unread ?n } WHERE { { SELECT ?fragment (SUM(IF(?read, 0, 1)) AS ?n) WHERE { ?fragment ret:holds ?m . GRAPH <${C}> { ?m ex:read ?read } } GROUP BY ?fragment } }""" .
ex:win a ret:Window ; ret:over <${C}> ; ret:size 20 .
ex:Total a owl:Class ; rdfs:subClassOf sem:Component ; sem:slug "ex-total" .
ex:TotalRendering a sem:Rendering ; sem:targets ex:Total ; sem:stratum 0 ; sem:watchesAnywhere ex:text .
ex:TotalRendering-sparql a sem:Rule ; sem:implements ex:TotalRendering ; sem:construct """
CONSTRUCT { ?root a <https://ia2.dev/spec/rdf-html#P> ; sem:renders $this ; <https://ia2.dev/spec/rdf-html#hasChild> ?t .
  ?t a <https://ia2.dev/spec/rdf-html#Text> ; <https://ia2.dev/spec/rdf-html#data> ?n . }
WHERE { { SELECT (COUNT(?m) AS ?c) WHERE { GRAPH <${C}> { ?m <${EX}text> ?x } } }
  BIND(CONCAT("total ", STR(?c)) AS ?n) BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root) BIND(IRI(CONCAT(STR($this), "/~t")) AS ?t) }""" .
${opts.total ? 'ex:total a ex:Total .' : ''}
ex:readAll a c:Button ; c:label "Read all" .
${
  opts.reaction
    ? `ex:ReadAll a beh:Reaction ; beh:when beh:Click ; beh:source ex:readAll ;
  beh:deletes """CONSTRUCT { ?m ex:read false } WHERE { GRAPH <${C}> { ?m ex:read false } }""" ;
  beh:inserts """CONSTRUCT { ?m ex:read true } WHERE { GRAPH <${C}> { ?m ex:read false } }""" .`
    : ''
}
`

export const id = (i: number) => `${C}/~m-${String(i).padStart(4, '0')}`

/** n members of 4 triples each (5 with a reply), in the collection's graph. */
export function seed(rt: { store: Runtime['store'] }, n: number, from = 0) {
  const f = rt.store.factory
  const g = f.namedNode(C)
  const out: Quad[] = []
  for (let i = from; i < from + n; i++) {
    const m = f.namedNode(id(i))
    out.push(f.quad(f.namedNode(C), f.namedNode(MEMBER), m, g))
    out.push(f.quad(m, f.namedNode(EX + 'at'), f.literal(String(i), f.namedNode(NS.xsd + 'integer')), g))
    out.push(f.quad(m, f.namedNode(EX + 'text'), f.literal(`message ${i}`), g))
    out.push(f.quad(m, f.namedNode(EX + 'read'), f.literal(i % 3 === 0 ? 'false' : 'true', f.namedNode(NS.xsd + 'boolean')), g))
    if (i % 10 === 5) out.push(f.quad(m, f.namedNode(EX + 'replyTo'), f.namedNode(id(i - 5)), g))
  }
  for (const q of out) rt.store.add(q)
  return out
}

export function make(opts: { total?: boolean; reaction?: boolean; members?: number; backend?: Backend } = {}) {
  const store = loadStore('wat', app(opts))
  if (opts.members) seed({ store }, opts.members)
  const runtime = new Runtime(store)
  const screen = runtime.project({ modality: MOD.Screen, layers: SCREEN_LAYERS }, (e) => {
    throw e
  })
  runtime.fragments.opts.schedule = (run) => queueMicrotask(run)
  const backend = opts.backend ?? memoryBackend()
  return { store, runtime, screen, backend }
}

export const R = (store: Runtime['store']) => store.factory.namedNode(RETENTION_GRAPH)
export const inGraph = (store: Runtime['store']) => store.match(null, null, null, store.factory.namedNode(C))
export const shows = (store: Runtime['store']) =>
  store
    .match(store.factory.namedNode(EX + 'win'), store.factory.namedNode(RET + 'shows'), null, R(store))
    .map((q) => q.object.value)
    .sort()
export const nodes = (store: Runtime['store']) => store.match(null, store.factory.namedNode(RET + 'of'), store.factory.namedNode(C), R(store)).filter((q) => q.subject.value.includes('/~fragment-'))
export const one = (store: Runtime['store'], s: string, p: string) => store.match(store.factory.namedNode(s), store.factory.namedNode(p), null)[0]?.object.value
export const sorted = (qs: Quad[]) => qs.map((q) => `${q.subject.value} ${q.predicate.value} ${q.object.value}`).sort()

