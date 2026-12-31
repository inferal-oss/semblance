// Writing what an engine holds as text: canonical N-Triples and N-Quads (RDF 1.2), and SELECT
// results as CSV and TSV (SPARQL 1.1 Query Results CSV and TSV Formats).
import { DEFAULT_GRAPH, Form, Kind, type Engine, type Solutions } from './engine.ts'

const XSD = 'http://www.w3.org/2001/XMLSchema#'
const XSD_STRING = XSD + 'string'

const SHORT: Record<string, string> = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\' }
const escaped = (c: string) => SHORT[c] ?? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')

/** The order of code points, which `<` on strings is not past U+FFFF. */
export function byCodePoint(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  if (i === n) return a.length - b.length
  const x = a.charCodeAt(i)
  const y = b.charCodeAt(i)
  // A surrogate stands for a character past every other one.
  const high = (c: number) => c >= 0xd800 && c <= 0xdfff
  return high(x) === high(y) ? x - y : high(x) ? 1 : -1
}

/** A quoted string, escaped only where canonical N-Triples escapes. */
export const ntString = (s: string): string => '"' + s.replace(/[\u0000-\u001F"\\\u007F\uFFFE\uFFFF]/g, escaped) + '"'

/** An IRI in angle brackets; a character an IRI cannot hold is escaped, for the reader to refuse. */
export const ntIri = (s: string): string => '<' + s.replace(/[\u0000-\u0020<>"{}|^`\\]/g, escaped) + '>'

/** A term in canonical N-Triples; `own` may write some terms (and parts of triple terms) its own way. */
export function ntTerm(e: Engine, id: number, own?: (id: number) => string | undefined): string {
  const written = own?.(id)
  if (written !== undefined) return written
  switch (e.kind(id)) {
    case Kind.Iri:
      return ntIri(e.value(id))
    case Kind.BlankNode:
      return '_:' + e.value(id)
    case Kind.Literal: {
      const text = ntString(e.value(id))
      const lang = e.lang(id)
      if (lang) return text + '@' + lang + ['', '--ltr', '--rtl'][e.direction(id)]
      const datatype = e.value(e.datatype(id))
      return datatype === XSD_STRING ? text : text + '^^' + ntIri(datatype)
    }
    case Kind.Triple:
      return `<<( ${e.tripleParts(id).map((x) => ntTerm(e, x, own)).join(' ')} )>>`
    default:
      throw new Error(`term ${id} cannot be written`)
  }
}

/**
 * Quads (4 ids each, as `match` gives them; every quad without `quads`) as canonical N-Quads, a line
 * each, in code point order. Those of the default graph are canonical N-Triples. Blank nodes keep
 * the engine's labels: this is the canonical form of the syntax, not of the graph (RDFC-1.0).
 */
export function toNQuads(e: Engine, quads: ArrayLike<number> = e.match()): string {
  const lines: string[] = []
  for (let i = 0; i < quads.length; i += 4) {
    const terms = [quads[i]!, quads[i + 1]!, quads[i + 2]!]
    if (quads[i + 3] !== DEFAULT_GRAPH) terms.push(quads[i + 3]!)
    lines.push(terms.map((t) => ntTerm(e, t)).join(' ') + ' .\n')
  }
  return lines.sort(byCodePoint).join('')
}

type Rows = Extract<Solutions, { form: Form.Select }>

function table(r: Solutions, header: (v: string) => string, separator: string, end: string, cell: (id: number) => string): string {
  if (r.form !== Form.Select) throw new Error('only the results of a SELECT are a table')
  const { vars, rows, count } = r as Rows
  let out = vars.map(header).join(separator) + end
  for (let i = 0; i < count; i++) out += vars.map((_, k) => (rows[i * vars.length + k] ? cell(rows[i * vars.length + k]!) : '')).join(separator) + end
  return out
}

/** SELECT results as CSV: values without their datatypes or languages, lines ended by CRLF (RFC 4180). */
export function toCsv(e: Engine, r: Solutions): string {
  const value = (id: number): string => {
    if (e.kind(id) === Kind.BlankNode) return '_:' + e.value(id)
    return e.kind(id) === Kind.Triple ? ntTerm(e, id) : e.value(id)
  }
  const quote = (s: string) => (/[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s)
  return table(r, quote, ',', '\r\n', (id) => quote(value(id)))
}

/** The numbers Turtle writes without quotes, by datatype. */
const BARE: Record<string, RegExp> = {
  [XSD + 'integer']: /^[+-]?[0-9]+$/,
  [XSD + 'decimal']: /^[+-]?[0-9]*\.[0-9]+$/,
  [XSD + 'double']: /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)[eE][+-]?[0-9]+$/,
}

/** SELECT results as TSV: terms as Turtle writes them, numbers bare where that reads back as the same term. */
export function toTsv(e: Engine, r: Solutions): string {
  const bare = (id: number) => (e.kind(id) === Kind.Literal && !e.lang(id) && BARE[e.value(e.datatype(id))]?.test(e.value(id)) ? e.value(id) : undefined)
  return table(r, (v) => '?' + v, '\t', '\n', (id) => ntTerm(e, id, bare))
}
