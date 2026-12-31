// Entailment (RDF 1.2 Semantics) over an engine: does one graph follow from another? Simple
// entailment is a match with the conclusion's blank nodes as variables, so it is an ASK. RDF and
// RDFS entailment are the same after the specification's patterns have been applied to the premise,
// as updates, until they add nothing; recognized datatypes are the same after every literal has been
// written in one form per value.
//
// What it does not do: patterns over generalized RDF (a rule whose result has a literal subject or a
// blank node predicate adds nothing, except the types of literals, kept on a node that stands for
// each), and datatypes other than those in VALUES.
import { DEFAULT_GRAPH, Engine, Form, Format, Kind } from './engine.ts'
import { canonicalXml } from './rdfxml.ts'
import { ntIri, ntString, ntTerm } from './serialize.ts'

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const XSD = 'http://www.w3.org/2001/XMLSchema#'

export type Regime = 'simple' | 'RDF' | 'RDFS'
export interface EntailmentOptions {
  regime?: Regime
  /** The datatypes whose values count, by IRI: "01" and "1" are then one xsd:integer, and "x" makes a graph inconsistent. */
  recognized?: Iterable<string>
}

// --- values ------------------------------------------------------------------------------------------

/**
 * A value as [its value space, one spelling]; undefined when the lexical form has no value. White
 * space around a number is no part of its lexical form (RDF 1.1 Concepts, 3.3).
 */
type Value = [space: string, spelling: string] | undefined

function decimal(lex: string): Value {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(lex)
  if (!m || !(m[2] || m[3])) return undefined
  const whole = m[2]!.replace(/^0+/, '') || '0'
  const part = (m[3] ?? '').replace(/0+$/, '')
  const zero = whole === '0' && !part
  return [XSD + 'decimal', (m[1] === '-' && !zero ? '-' : '') + whole + (part ? '.' + part : '')]
}

const integer =
  (min?: bigint, max?: bigint) =>
  (lex: string): Value => {
    if (!/^[+-]?\d+$/.test(lex)) return undefined
    const n = BigInt(lex.replace(/^\+/, ''))
    return (min !== undefined && n < min) || (max !== undefined && n > max) ? undefined : [XSD + 'decimal', String(n)]
  }
const bits = (n: number) => integer(-(1n << BigInt(n - 1)), (1n << BigInt(n - 1)) - 1n)
const unsigned = (n: number) => integer(0n, (1n << BigInt(n)) - 1n)

const floating =
  (type: string, round: (n: number) => number) =>
  (lex: string): Value => {
    if (!/^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/.test(lex)) return undefined
    const n = round(Number(lex.replace('INF', 'Infinity')))
    return [XSD + type, Object.is(n, -0) ? '-0' : String(n)]
  }

/** JSON as one text per value: members sorted, numbers as the doubles they are (-0 and infinities included). */
function json(v: unknown): string {
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v)
  if (Array.isArray(v)) return `[${v.map(json).join(',')}]`
  if (typeof v !== 'object' || v === null) return JSON.stringify(v)
  return `{${Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${json(x)}`).join(',')}}`
}

/** The datatypes that can be recognized, from a lexical form to its value. */
export const VALUES: Record<string, (lex: string) => Value> = {
  [XSD + 'string']: (lex) => [XSD + 'string', lex],
  [XSD + 'boolean']: (lex) => (/^(true|1)$/.test(lex) ? [XSD + 'boolean', 'true'] : /^(false|0)$/.test(lex) ? [XSD + 'boolean', 'false'] : undefined),
  [XSD + 'decimal']: decimal,
  [XSD + 'integer']: integer(),
  [XSD + 'nonNegativeInteger']: integer(0n),
  [XSD + 'positiveInteger']: integer(1n),
  [XSD + 'nonPositiveInteger']: integer(undefined, 0n),
  [XSD + 'negativeInteger']: integer(undefined, -1n),
  [XSD + 'long']: bits(64),
  [XSD + 'int']: bits(32),
  [XSD + 'short']: bits(16),
  [XSD + 'byte']: bits(8),
  [XSD + 'unsignedLong']: unsigned(64),
  [XSD + 'unsignedInt']: unsigned(32),
  [XSD + 'unsignedShort']: unsigned(16),
  [XSD + 'unsignedByte']: unsigned(8),
  [XSD + 'float']: floating('float', Math.fround),
  [XSD + 'double']: floating('double', (n) => n),
  [RDF + 'XMLLiteral']: (lex) => {
    const text = canonicalXml(lex)
    return text === undefined ? undefined : [RDF + 'XMLLiteral', text]
  },
  [RDF + 'JSON']: (lex) => {
    try {
      return [RDF + 'JSON', json(JSON.parse(lex))]
    } catch {
      return undefined
    }
  },
}

/** Whether the value written `spelling` in `space` is one of datatype `type`'s. */
function inValueSpace(type: string, [space, spelling]: NonNullable<Value>): boolean {
  const v = VALUES[type]!(spelling)
  return v !== undefined && v[0] === space
}

// --- patterns ----------------------------------------------------------------------------------------

const PREFIXES = `PREFIX rdf: <${RDF}> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n`

const RDF_AXIOMS = `rdf:type a rdf:Property . rdf:subject a rdf:Property . rdf:predicate a rdf:Property . rdf:object a rdf:Property .
rdf:first a rdf:Property . rdf:rest a rdf:Property . rdf:value a rdf:Property . rdf:nil a rdf:List . rdf:reifies a rdf:Property .`

const RDFS_AXIOMS = `rdf:type rdfs:domain rdfs:Resource ; rdfs:range rdfs:Class .
rdfs:domain rdfs:domain rdf:Property ; rdfs:range rdfs:Class .
rdfs:range rdfs:domain rdf:Property ; rdfs:range rdfs:Class .
rdfs:subPropertyOf rdfs:domain rdf:Property ; rdfs:range rdf:Property .
rdfs:subClassOf rdfs:domain rdfs:Class ; rdfs:range rdfs:Class .
rdf:subject rdfs:domain rdf:Statement ; rdfs:range rdfs:Resource .
rdf:predicate rdfs:domain rdf:Statement ; rdfs:range rdfs:Resource .
rdf:object rdfs:domain rdf:Statement ; rdfs:range rdfs:Resource .
rdf:reifies rdfs:domain rdfs:Resource ; rdfs:range rdfs:Proposition .
rdfs:member rdfs:domain rdfs:Resource ; rdfs:range rdfs:Resource .
rdf:first rdfs:domain rdf:List ; rdfs:range rdfs:Resource .
rdf:rest rdfs:domain rdf:List ; rdfs:range rdf:List .
rdfs:seeAlso rdfs:domain rdfs:Resource ; rdfs:range rdfs:Resource .
rdfs:isDefinedBy rdfs:domain rdfs:Resource ; rdfs:range rdfs:Resource ; rdfs:subPropertyOf rdfs:seeAlso .
rdfs:comment rdfs:domain rdfs:Resource ; rdfs:range rdfs:Literal .
rdfs:label rdfs:domain rdfs:Resource ; rdfs:range rdfs:Literal .
rdf:value rdfs:domain rdfs:Resource ; rdfs:range rdfs:Resource .
rdf:Alt rdfs:subClassOf rdfs:Container . rdf:Bag rdfs:subClassOf rdfs:Container . rdf:Seq rdfs:subClassOf rdfs:Container .
rdfs:ContainerMembershipProperty rdfs:subClassOf rdf:Property .
rdfs:Datatype rdfs:subClassOf rdfs:Class .`

const RDF_PATTERNS = ['INSERT { ?p a rdf:Property } WHERE { ?s ?p ?o }']

/** RDF 1.2 Semantics, "Patterns of RDFS entailment", by the names it gives them. */
const RDFS_PATTERNS = [
  /* rdfs2 */ 'INSERT { ?s a ?c } WHERE { ?p rdfs:domain ?c . ?s ?p ?o }',
  /* rdfs3 */ 'INSERT { ?o a ?c } WHERE { ?p rdfs:range ?c . ?s ?p ?o }',
  /* rdfs4 */ 'INSERT { ?s a rdfs:Resource . ?p a rdfs:Resource . ?o a rdfs:Resource } WHERE { ?s ?p ?o }',
  /* rdfs5 */ 'INSERT { ?a rdfs:subPropertyOf ?c } WHERE { ?a rdfs:subPropertyOf ?b . ?b rdfs:subPropertyOf ?c }',
  /* rdfs6 */ 'INSERT { ?p rdfs:subPropertyOf ?p } WHERE { ?p a rdf:Property }',
  /* rdfs7 */ 'INSERT { ?s ?q ?o } WHERE { ?p rdfs:subPropertyOf ?q . ?s ?p ?o }',
  /* rdfs8, rdfs10 */ 'INSERT { ?c rdfs:subClassOf rdfs:Resource , ?c } WHERE { ?c a rdfs:Class }',
  /* rdfs9 */ 'INSERT { ?s a ?d } WHERE { ?c rdfs:subClassOf ?d . ?s a ?c }',
  /* rdfs11 */ 'INSERT { ?a rdfs:subClassOf ?c } WHERE { ?a rdfs:subClassOf ?b . ?b rdfs:subClassOf ?c }',
  /* rdfs12 */ 'INSERT { ?p rdfs:subPropertyOf rdfs:member } WHERE { ?p a rdfs:ContainerMembershipProperty }',
  /* rdfs13 */ 'INSERT { ?d rdfs:subClassOf rdfs:Literal } WHERE { ?d a rdfs:Datatype }',
]

// --- entailment -----------------------------------------------------------------------------------------

/**
 * Whether the default graph of `premise` entails that of `conclusion`; without a conclusion,
 * whether the premise is inconsistent (and so entails everything). `module` is an engine build
 * (the premise's, or any), for an instance to work in; neither graph is changed.
 */
export function entails(module: WebAssembly.Module, premise: Engine, conclusion?: Engine, options: EntailmentOptions = {}): boolean {
  const regime = options.regime ?? 'simple'
  const recognized = new Set([...(options.recognized ?? []), ...(regime === 'simple' ? [] : [XSD + 'string'])])
  // Every plain literal of RDF 1.2 has one of these, whose lexical form is its value.
  recognized.delete(RDF + 'langString')
  recognized.delete(RDF + 'dirLangString')
  for (const d of recognized) if (!Object.hasOwn(VALUES, d)) throw new Error(`datatype <${d}> cannot be recognized`)

  /** The values met, by how `rewrite` writes them. */
  const values = new Map<string, NonNullable<Value>>()
  let illTyped = false
  /** A graph's triples as text, its recognized literals in one form per value and its blank nodes as `blank` says. */
  const rewrite = (e: Engine, blank: (label: string) => string) => {
    const own = (id: number): string | undefined => {
      if (e.kind(id) === Kind.BlankNode) return blank(e.value(id))
      if (e.kind(id) !== Kind.Literal || e.lang(id)) return undefined
      const type = e.value(e.datatype(id))
      if (!recognized.has(type)) return undefined
      const v = VALUES[type]!(e.value(id))
      if (!v) {
        illTyped = true
        return undefined
      }
      // As `ntTerm` writes the literal once it is loaded.
      const text = ntString(v[1]) + (v[0] === XSD + 'string' ? '' : '^^' + ntIri(v[0]))
      values.set(text, v)
      return text
    }
    const quads = e.match(0, 0, 0, DEFAULT_GRAPH)
    const out: [string, string, string][] = []
    for (let i = 0; i < quads.length; i += 4) out.push([ntTerm(e, quads[i]!, own), ntTerm(e, quads[i + 1]!, own), ntTerm(e, quads[i + 2]!, own)])
    return out
  }
  const lines = (triples: [string, string, string][]) => triples.map((t) => t.join(' ') + ' .\n').join('')

  const names = new Map<string, string>()
  const given = rewrite(premise, (label) => {
    let n = names.get(label)
    if (!n) names.set(label, (n = `_:p${names.size}`))
    return n
  })
  // A literal without a value, anywhere: no interpretation satisfies the graph.
  if (illTyped) return true
  const variables = new Map<string, string>()
  const goal = conclusion && lines(rewrite(conclusion, (label) => {
    let v = variables.get(label)
    if (!v) variables.set(label, (v = `?b${variables.size}`))
    return v
  }))
  const impossible = illTyped

  const work = new Engine(module)
  work.load(Format.NTriples, lines(given))
  if (regime !== 'simple') {
    // A node stands for each literal, with its datatype as its type (rdfD1): rules reach the types
    // of literals through it.
    const stands = new Map<string, { node: number; types: string[] }>()
    const typeOf = work.iri(RDF + 'type')
    const datatypes = [...recognized, RDF + 'langString', RDF + 'dirLangString']
    const quads = work.match(0, 0, 0, DEFAULT_GRAPH)
    for (let i = 0; i < quads.length; i += 4) {
      const o = quads[i + 2]!
      if (work.kind(o) !== Kind.Literal) continue
      const text = ntTerm(work, o)
      const lang = work.lang(o)
      const v = values.get(text)
      if (!v && !lang) continue
      let stand = stands.get(text)
      if (!stand) {
        // Every datatype that counts here and has the value.
        stands.set(text, (stand = { node: work.bnode(), types: lang ? [work.value(work.datatype(o))] : [...recognized].filter((d) => inValueSpace(d, v!)) }))
        for (const t of stand.types) work.add(stand.node, typeOf, work.iri(t))
      }
      work.add(quads[i]!, quads[i + 1]!, stand.node)
    }
    // Of the endless rdf:_1, rdf:_2, …, those either graph names, and the first.
    const members = new Set([`<${RDF}_1>`, ...(lines(given) + (goal ?? '')).match(new RegExp(`<${RDF}_[1-9][0-9]*>`, 'g')) ?? []])
    let axioms = RDF_AXIOMS + [...members].map((p) => `${p} a rdf:Property .\n`).join('')
    const patterns = [...RDF_PATTERNS]
    if (regime === 'RDFS') {
      axioms += RDFS_AXIOMS
      axioms += [...members].map((p) => `${p} a rdfs:ContainerMembershipProperty ; rdfs:domain rdfs:Resource ; rdfs:range rdfs:Resource .\n`).join('')
      axioms += datatypes.map((d) => `<${d}> a rdfs:Datatype .\n`).join('')
      patterns.push(...RDFS_PATTERNS)
      propositions(work)
    }
    work.load(Format.Turtle, PREFIXES + axioms)
    const step = PREFIXES + patterns.join(' ;\n')
    for (let before = -1; before !== work.quadCount(); ) {
      before = work.quadCount()
      work.update(step)
    }
    // A literal typed with a datatype its value is not one of: inconsistent.
    for (const { node, types } of stands.values()) for (const d of datatypes) if (!types.includes(d) && work.has(node, typeOf, work.iri(d))) return true
  }
  if (goal === undefined || impossible) return false
  const r = work.prepare(`ASK {\n${goal}}`).run()
  return r.form === Form.Ask && r.value
}

/**
 * The triple terms of a graph denote propositions (RDF 1.2 Semantics, RDFS). A triple term is no
 * subject, so, as for literals, a node stands for each: it is the object wherever the term is.
 */
function propositions(e: Engine): void {
  const nodes = new Map<number, number>()
  const type = e.iri(RDF + 'type')
  const proposition = e.iri('http://www.w3.org/2000/01/rdf-schema#Proposition')
  const quads = e.match(0, 0, 0, DEFAULT_GRAPH)
  const node = (term: number): number => {
    let n = nodes.get(term)
    if (!n) {
      nodes.set(term, (n = e.bnode()))
      e.add(n, type, proposition)
      const o = e.tripleParts(term)[2]
      if (e.kind(o) === Kind.Triple) node(o)
    }
    return n
  }
  for (let i = 0; i < quads.length; i += 4) if (e.kind(quads[i + 2]!) === Kind.Triple) e.add(quads[i]!, quads[i + 1]!, node(quads[i + 2]!))
}
