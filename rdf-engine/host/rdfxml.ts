// RDF/XML (RDF 1.1 XML Syntax, with the RDF 1.2 additions the W3C suite tests) as N-Triples, which
// either engine build loads. It is host code rather than a load format of the ABI: few pages meet
// RDF/XML, so what they download should not carry a parser for it. `loadRdfXml` is the way in.
//
// RDF 1.2: `rdf:annotation` and `rdf:annotationNodeID` name a statement's reifier in any document;
// `its:dir` needs an `rdf:version` in scope from 1.2-basic, `rdf:parseType="Triple"` one from 1.2.
import { DEFAULT_GRAPH, Format, type Engine } from './engine.ts'
import { byCodePoint, ntIri, ntString } from './serialize.ts'

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const XML = 'http://www.w3.org/XML/1998/namespace'
const XMLNS = 'http://www.w3.org/2000/xmlns/'
const ITS = 'http://www.w3.org/2005/11/its'

export class RdfXmlError extends Error {
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`)
    this.name = 'RdfXmlError'
  }
}

// --- XML (1.0, with namespaces; no external entities) ---------------------------------------

/** Elements nested deeper than this are refused, before the parser runs out of stack. */
const MAX_DEPTH = 1000
/** What entity references may expand to in one document, in characters. */
const MAX_EXPANSION = 1_000_000

interface Attr {
  /** The name as written, its prefix, its namespace ('' for none) and local name. */
  qname: string
  prefix: string
  ns: string
  local: string
  value: string
}
interface Element {
  kind: 'element'
  qname: string
  prefix: string
  ns: string
  local: string
  attrs: Attr[]
  /** Every namespace in scope, by prefix ('' the default one). */
  scope: ReadonlyMap<string, string>
  children: Node[]
  line: number
}
type Node = Element | { kind: 'text'; text: string } | { kind: 'comment'; text: string } | { kind: 'pi'; target: string; text: string }

const NC_START = 'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}'
const NC = `[${NC_START}][${NC_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040]*`
const NCNAME = new RegExp(`^${NC}$`, 'u')
const NAME = new RegExp(`(?:${NC}|:)(?::|${NC}|[\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040])*`, 'uy')
const QNAME = new RegExp(`^(?:(${NC}):)?(${NC})$`, 'u')
// eslint-disable-next-line no-control-regex
const NOT_XML_CHAR = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u
const SPACE = /[ \t\n]*/y
const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' }

class XmlParser {
  private i = 0
  /** The line at `counted`, which follows the cursor. */
  private lines = 1
  private counted = 0
  private depth = 0
  private readonly entities: Map<string, string>
  private readonly budget: { left: number }
  /** The entities being expanded, to refuse one that contains itself. */
  private readonly within: string[]
  /** The line of the reference whose replacement this parses; undefined in the document itself. */
  private readonly at: number | undefined

  constructor(
    private readonly s: string,
    parent?: XmlParser,
    entity?: string,
  ) {
    this.entities = parent?.entities ?? new Map()
    this.budget = parent?.budget ?? { left: MAX_EXPANSION }
    this.within = parent ? [...parent.within, entity!] : []
    this.at = parent?.line()
    this.depth = parent?.depth ?? 0
  }

  line(): number {
    if (this.at !== undefined) return this.at
    for (; this.counted < this.i; this.counted++) if (this.s[this.counted] === '\n') this.lines++
    return this.lines
  }

  fail(message: string): never {
    throw new RdfXmlError(message, this.line())
  }

  private has(t: string): boolean {
    return this.s.startsWith(t, this.i)
  }

  private eat(t: string): boolean {
    if (!this.has(t)) return false
    this.i += t.length
    return true
  }

  private expect(t: string): void {
    if (!this.eat(t)) this.fail(`expected ${t}`)
  }

  /** Skip white space; whether there was any. */
  private space(): boolean {
    SPACE.lastIndex = this.i
    SPACE.exec(this.s)
    const moved = SPACE.lastIndex > this.i
    this.i = SPACE.lastIndex
    return moved
  }

  private name(): string {
    NAME.lastIndex = this.i
    const m = NAME.exec(this.s)
    if (!m) return this.fail('expected a name')
    this.i = NAME.lastIndex
    return m[0]
  }

  /** The text up to `end`, which is passed over. */
  private until(end: string, what: string): string {
    const k = this.s.indexOf(end, this.i)
    if (k < 0) this.fail(`${what} is not closed`)
    const text = this.s.slice(this.i, k)
    this.i = k + end.length
    return text
  }

  document(): Element {
    const bad = NOT_XML_CHAR.exec(this.s)
    if (bad) {
      this.i = bad.index
      this.fail('a character XML does not allow')
    }
    if (/^<\?xml[ \t\n]/.test(this.s)) {
      const decl = this.until('?>', 'the XML declaration')
      if (!/^<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(["'])1\.[0-9]+\1([ \t\n]+encoding[ \t\n]*=[ \t\n]*(["'])[A-Za-z][\w.-]*\3)?([ \t\n]+standalone[ \t\n]*=[ \t\n]*(["'])(yes|no)\5)?[ \t\n]*$/.test(decl)) this.fail('a malformed XML declaration')
    }
    let doctype = false
    for (;;) {
      this.space()
      if (this.has('<!--')) this.comment()
      else if (this.has('<?')) this.pi()
      else if (!doctype && this.has('<!DOCTYPE')) {
        doctype = true
        this.doctype()
      } else break
    }
    if (!this.has('<')) this.fail('expected an element')
    const root = this.element(new Map([['xml', XML]]))
    for (;;) {
      this.space()
      if (this.has('<!--')) this.comment()
      else if (this.has('<?')) this.pi()
      else break
    }
    if (this.i < this.s.length) this.fail('content after the document element')
    return root
  }

  private comment(): Node {
    this.expect('<!--')
    const text = this.until('--', 'a comment')
    if (!this.eat('>')) this.fail('"--" in a comment')
    return { kind: 'comment', text }
  }

  private pi(): Node {
    this.expect('<?')
    const target = this.name()
    if (target.includes(':') || target.toLowerCase() === 'xml') this.fail(`a processing instruction cannot be named ${target}`)
    const spaced = this.space()
    const text = this.until('?>', 'a processing instruction')
    if (text && !spaced) this.fail('expected white space after the name of a processing instruction')
    return { kind: 'pi', target, text }
  }

  /** The internal subset's general entities are kept; every other declaration is passed over. */
  private doctype(): void {
    this.expect('<!DOCTYPE')
    if (!this.space()) this.fail('expected white space')
    this.name()
    this.space()
    this.externalId()
    this.space()
    if (this.eat('[')) {
      for (;;) {
        this.space()
        if (this.eat(']')) break
        if (this.has('<!--')) this.comment()
        else if (this.has('<?')) this.pi()
        else if (this.eat('%')) {
          this.name()
          this.expect(';')
        } else if (this.eat('<!ENTITY')) this.entity()
        else if (this.eat('<!')) {
          this.name()
          while (!this.eat('>')) {
            if (this.has('"') || this.has("'")) this.quoted()
            else if (this.i++ >= this.s.length) this.fail('a declaration is not closed')
          }
        } else this.fail('expected a declaration')
      }
      this.space()
    }
    this.expect('>')
  }

  private quoted(): string {
    const q = this.s[this.i]
    if (q !== '"' && q !== "'") return this.fail('expected a quoted value')
    this.i++
    return this.until(q, 'a quoted value')
  }

  private externalId(): boolean {
    if (this.eat('SYSTEM')) {
      this.space()
      this.quoted()
      return true
    }
    if (this.eat('PUBLIC')) {
      this.space()
      this.quoted()
      this.space()
      this.quoted()
      return true
    }
    return false
  }

  private entity(): void {
    this.space()
    const parameter = this.eat('%')
    if (parameter) this.space()
    const name = this.name()
    this.space()
    if (this.externalId()) {
      this.space()
      if (this.eat('NDATA')) {
        this.space()
        this.name()
      }
    } else {
      // Character references are replaced now, entity references where the entity is used.
      const value = this.quoted().replace(/&#[^;]*;?/g, (r) => this.charRef(r))
      if (!parameter && !this.entities.has(name)) this.entities.set(name, value)
    }
    this.space()
    this.expect('>')
  }

  private charRef(r: string): string {
    const m = /^&#(?:x([0-9a-fA-F]+)|([0-9]+));$/.exec(r)
    const code = m ? parseInt(m[1] ?? m[2]!, m[1] ? 16 : 10) : -1
    const c = code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    if (!c || NOT_XML_CHAR.test(c)) this.fail(`${r} is not a character reference`)
    return c
  }

  /** The reference at the cursor: a character's text, or an entity's name and replacement. */
  private reference(): { text: string } | { entity: string; value: string } {
    const r = /&[^;<&\s]*;/y
    r.lastIndex = this.i
    const m = r.exec(this.s)?.[0]
    if (!m) return this.fail('"&" starts no reference')
    this.i += m.length
    if (m[1] === '#') return { text: this.charRef(m) }
    const entity = m.slice(1, -1)
    if (Object.hasOwn(PREDEFINED, entity)) return { text: PREDEFINED[entity]! }
    const value = this.entities.get(entity)
    if (value === undefined) return this.fail(`entity ${entity} is not declared in the document`)
    if (this.within.includes(entity)) this.fail(`entity ${entity} contains itself`)
    if ((this.budget.left -= value.length) < 0) this.fail('entities expand to too much text')
    return { entity, value }
  }

  /** An attribute's value from the cursor to `end` (undefined: the end of an entity's replacement). */
  private attValue(end?: string): string {
    let out = ''
    for (;;) {
      if (this.i >= this.s.length) return end === undefined ? out : this.fail('an attribute value is not closed')
      const c = this.s[this.i]!
      if (c === end) {
        this.i++
        return out
      }
      if (c === '<') this.fail('"<" in an attribute value')
      if (c === '&') {
        const r = this.reference()
        out += 'text' in r ? r.text : new XmlParser(r.value, this, r.entity).attValue()
      } else {
        out += c === '\t' || c === '\n' ? ' ' : c
        this.i++
      }
    }
  }

  private element(outer: ReadonlyMap<string, string>): Element {
    const line = this.line()
    if (++this.depth > MAX_DEPTH) this.fail(`elements nested deeper than ${MAX_DEPTH}`)
    this.expect('<')
    const qname = this.name()
    const raw: [string, string][] = []
    let empty = false
    for (;;) {
      const spaced = this.space()
      if (this.eat('>')) break
      if (this.eat('/>')) {
        empty = true
        break
      }
      if (!spaced) this.fail('expected white space before an attribute')
      const name = this.name()
      this.space()
      this.expect('=')
      this.space()
      const q = this.s[this.i]
      if (q !== '"' && q !== "'") this.fail('expected a quoted value')
      this.i++
      if (raw.some(([n]) => n === name)) this.fail(`attribute ${name} given twice`)
      raw.push([name, this.attValue(q)])
    }

    let scope = outer
    const declare = (prefix: string, ns: string) => {
      if (scope === outer) scope = new Map(outer)
      ;(scope as Map<string, string>).set(prefix, ns)
    }
    for (const [name, value] of raw) {
      if (name !== 'xmlns' && !name.startsWith('xmlns:')) continue
      const prefix = name.slice(6)
      if (name !== 'xmlns' && !NCNAME.test(prefix)) this.fail(`${name} declares no prefix`)
      if (prefix === 'xmlns' || (prefix === 'xml') !== (value === XML) || value === XMLNS) this.fail(`${name} cannot be bound to ${value}`)
      if (prefix && !value) this.fail(`${name} is empty`)
      declare(prefix, value)
    }
    const resolve = (name: string, attribute: boolean) => {
      const m = QNAME.exec(name)
      if (!m) return this.fail(`${name} is not a qualified name`)
      const prefix = m[1] ?? ''
      const ns = prefix || !attribute ? scope.get(prefix) : ''
      if (ns === undefined && prefix) this.fail(`prefix ${prefix} is not declared`)
      return { qname: name, prefix, ns: ns ?? '', local: m[2]! }
    }
    const attrs: Attr[] = []
    for (const [name, value] of raw) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue
      const a = { ...resolve(name, true), value }
      if (a.ns && attrs.some((b) => b.ns === a.ns && b.local === a.local)) this.fail(`attribute ${name} given twice`)
      attrs.push(a)
    }
    const el: Element = { kind: 'element', ...resolve(qname, false), attrs, scope, children: [], line }
    if (!empty) {
      el.children = this.content(scope)
      if (!this.eat('</')) this.fail(`element ${qname} is not closed`)
      const end = this.name()
      if (end !== qname) this.fail(`element ${qname} is closed by ${end}`)
      this.space()
      this.expect('>')
    }
    this.depth--
    return el
  }

  /** The whole of the text as an element's content. */
  fragment(): Node[] {
    const nodes = this.content(new Map([['xml', XML]]))
    if (this.i < this.s.length) this.fail('an element is closed that was not opened')
    return nodes
  }

  /** Content up to an end tag, or the end of an entity's replacement. */
  private content(scope: ReadonlyMap<string, string>): Node[] {
    const out: Node[] = []
    const text = (t: string) => {
      const last = out.at(-1)
      if (last?.kind === 'text') last.text += t
      else if (t) out.push({ kind: 'text', text: t })
    }
    while (this.i < this.s.length && !this.has('</')) {
      if (this.has('<!--')) out.push(this.comment())
      else if (this.eat('<![CDATA[')) text(this.until(']]>', 'a CDATA section'))
      else if (this.has('<?')) out.push(this.pi())
      else if (this.has('<')) out.push(this.element(scope))
      else if (this.has('&')) {
        const r = this.reference()
        if ('text' in r) text(r.text)
        else {
          const inner = new XmlParser(r.value, this, r.entity)
          for (const n of inner.content(scope)) n.kind === 'text' ? text(n.text) : out.push(n)
          if (inner.i < inner.s.length) this.fail(`entity ${r.entity} closes an element it does not open`)
        }
      } else {
        const m = /[^<&]+/y
        m.lastIndex = this.i
        const t = m.exec(this.s)![0]
        if (t.includes(']]>')) this.fail('"]]>" in text')
        this.i += t.length
        text(t)
      }
    }
    return out
  }
}

// --- XML literals ----------------------------------------------------------------------------

const escapeText = (s: string) => s.replace(/[&<>\r]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&#xD;'))
const escapeAttr = (s: string) => s.replace(/[&<"\t\n\r]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '"' ? '&quot;' : c === '\t' ? '&#x9;' : c === '\n' ? '&#xA;' : '&#xD;'))

/** Exclusive XML Canonicalization, with comments, of an element's content. */
function canonical(nodes: Node[], rendered: ReadonlyMap<string, string>): string {
  let out = ''
  for (const n of nodes) {
    if (n.kind === 'text') out += escapeText(n.text)
    else if (n.kind === 'comment') out += `<!--${n.text}-->`
    else if (n.kind === 'pi') out += `<?${n.target}${n.text ? ' ' + n.text : ''}?>`
    else {
      // The namespaces this element's own names use, where no element around it wrote them.
      const now = new Map(rendered)
      const used = new Set([n.prefix, ...n.attrs.flatMap((a) => (a.prefix ? [a.prefix] : []))])
      used.delete('xml')
      out += '<' + n.qname
      for (const p of [...used].sort(byCodePoint)) {
        const ns = n.scope.get(p) ?? ''
        if ((now.get(p) ?? '') === ns) continue
        now.set(p, ns)
        out += ` xmlns${p ? ':' + p : ''}="${escapeAttr(ns)}"`
      }
      for (const a of [...n.attrs].sort((a, b) => byCodePoint(a.ns, b.ns) || byCodePoint(a.local, b.local))) out += ` ${a.qname}="${escapeAttr(a.value)}"`
      out += `>${canonical(n.children, now)}</${n.qname}>`
    }
  }
  return out
}

/** An `rdf:XMLLiteral`'s value in one form, by its lexical form; undefined when that is not XML content. */
export function canonicalXml(text: string): string | undefined {
  if (NOT_XML_CHAR.test(text)) return undefined
  try {
    return canonical(new XmlParser(text.replace(/\r\n?/g, '\n')).fragment(), new Map())
  } catch (e) {
    if (e instanceof RdfXmlError) return undefined
    throw e
  }
}

// --- IRIs --------------------------------------------------------------------------------------

const PARTS = /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#([^]*))?$/

function removeDots(path: string): string {
  const out: string[] = []
  const segments = path.split('/')
  segments.forEach((s, i) => {
    const last = i === segments.length - 1
    if (s === '.' || s === '..') {
      if (s === '..' && out.length > 1) out.pop()
      if (last) out.push('')
    } else out.push(s)
  })
  return out.join('/')
}

/** RFC 3986, 5.2, as the engines resolve: an absolute reference is kept as written. */
export function resolveIri(base: string, ref: string): string {
  const [, scheme, authority, path, query, fragment] = PARTS.exec(ref)!
  if (scheme !== undefined || !base) return ref
  const [, bScheme, bAuthority, bPath, bQuery] = PARTS.exec(base)!
  let auth = bAuthority
  let p: string
  let q = query
  if (authority !== undefined) {
    auth = authority
    p = removeDots(path!)
  } else if (!path) {
    p = bPath!
    q ??= bQuery
  } else if (path.startsWith('/')) p = removeDots(path)
  else p = removeDots(bAuthority !== undefined && !bPath ? '/' + path : bPath!.slice(0, bPath!.lastIndexOf('/') + 1) + path)
  return (bScheme !== undefined ? bScheme + ':' : '') + (auth !== undefined ? '//' + auth : '') + p + (q !== undefined ? '?' + q : '') + (fragment !== undefined ? '#' + fragment : '')
}

// --- the grammar (RDF 1.1 XML Syntax, 7.2; RDF 1.2 XML Syntax, 6.2) ------------------------------

/** What an element inherits. */
interface Context {
  base: string
  lang: string
  dir: string
  /** The `rdf:version` in scope: 0 none or 1.1, 1 1.2-basic, 2 1.2. */
  level: 0 | 1 | 2
}
/** A term as N-Triples writes it. */
type Nt = string

const rdf = (local: string): Nt => `<${RDF}${local}>`
const SYNTAX = new Set(['RDF', 'ID', 'about', 'annotation', 'annotationNodeID', 'parseType', 'resource', 'nodeID', 'datatype', 'version', 'aboutEach', 'aboutEachPrefix', 'bagID'])
/** Names without a namespace that attributes may still have (they are read as `rdf:`). */
const UNQUALIFIED = new Set(['ID', 'about', 'resource', 'parseType', 'type'])
const isSpace = (s: string) => /^[ \t\n\r]*$/.test(s)
const elements = (e: Element) => e.children.filter((c) => c.kind === 'element')

class Reader {
  triples: [Nt, Nt, Nt][] = []
  private blanks = 0
  private readonly labels = new Map<string, Nt>()
  private readonly ids = new Set<string>()
  private line = 1

  fail(message: string): never {
    throw new RdfXmlError(message, this.line)
  }

  private fresh(): Nt {
    return `_:b${this.blanks++}`
  }

  private node(label: string): Nt {
    if (!NCNAME.test(label)) this.fail(`"${label}" cannot name a blank node`)
    let b = this.labels.get(label)
    if (!b) this.labels.set(label, (b = this.fresh()))
    return b
  }

  private iri(cx: Context, ref: string): Nt {
    const iri = resolveIri(cx.base, ref)
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(iri)) this.fail(`<${ref}> is relative, and there is no base`)
    return ntIri(iri)
  }

  private id(cx: Context, name: string): Nt {
    if (!NCNAME.test(name)) this.fail(`rdf:ID "${name}" is not a name`)
    const iri = this.iri(cx, '#' + name)
    if (this.ids.has(iri)) this.fail(`rdf:ID "${name}" is used twice`)
    this.ids.add(iri)
    return iri
  }

  private literal(cx: Context, text: string): Nt {
    return ntString(text) + (cx.lang ? '@' + cx.lang + (cx.dir ? '--' + cx.dir : '') : '')
  }

  private emit(s: Nt, p: Nt, o: Nt): void {
    this.triples.push([s, p, o])
  }

  /** An element's context, and its attributes that say something to RDF, by IRI. */
  private context(cx: Context, e: Element): { cx: Context; attrs: Map<string, string> } {
    this.line = e.line
    const out = { ...cx }
    const attrs = new Map<string, string>()
    let dir: string | undefined
    for (const a of e.attrs) {
      if (a.ns === XML) {
        // A base's fragment is no part of it.
        if (a.local === 'base') out.base = resolveIri(cx.base, a.value).replace(/#[^]*$/, '')
        else if (a.local === 'lang') out.lang = a.value
        continue
      }
      if (/^xml/i.test(a.prefix || a.local)) continue
      if (!a.ns && !UNQUALIFIED.has(a.local)) this.fail(`attribute ${a.qname} has no namespace`)
      const iri = (a.ns || RDF) + a.local
      if (iri === RDF + 'version') out.level = a.value === '1.1' ? 0 : a.value === '1.2-basic' ? 1 : 2
      else if (iri === ITS + 'dir') dir = a.value
      else if (iri === ITS + 'version') continue
      else if (attrs.has(iri)) this.fail(`attribute ${a.qname} given twice`)
      else attrs.set(iri, a.value)
    }
    if (dir !== undefined && out.level) {
      if (dir !== 'ltr' && dir !== 'rtl' && dir !== '') this.fail(`"${dir}" is not a direction`)
      out.dir = dir
    }
    return { cx: out, attrs }
  }

  /** The property attributes left in `attrs`, about `s`. */
  private properties(cx: Context, s: Nt, attrs: Map<string, string>): void {
    for (const [iri, value] of attrs) {
      if (iri === RDF + 'type') this.emit(s, rdf('type'), this.iri(cx, value))
      else this.emit(s, ntIri(iri), this.literal(cx, value))
    }
  }

  private checkPropertyAttrs(attrs: Map<string, string>): void {
    for (const iri of attrs.keys()) {
      const local = iri.startsWith(RDF) ? iri.slice(RDF.length) : ''
      if (SYNTAX.has(local) || local === 'Description' || local === 'li') this.fail(`attribute rdf:${local} is not allowed here`)
    }
  }

  document(root: Element, base: string): void {
    const cx: Context = { base: base.replace(/#[^]*$/, ''), lang: '', dir: '', level: 0 }
    if (root.ns !== RDF || root.local !== 'RDF') {
      this.nodeElement(cx, root)
      return
    }
    const c = this.context(cx, root)
    if (c.attrs.size) this.fail('rdf:RDF takes no attributes')
    this.nodeElements(c.cx, root)
  }

  private onlyElements(e: Element): Element[] {
    for (const c of e.children) if (c.kind === 'text' && !isSpace(c.text)) this.fail(`text in ${e.qname}, which holds elements`)
    return elements(e)
  }

  private nodeElements(cx: Context, e: Element): Nt[] {
    return this.onlyElements(e).map((n) => this.nodeElement(cx, n))
  }

  private name(e: Element, not: string): Nt {
    if (!e.ns) this.fail(`element ${e.qname} has no namespace`)
    if (e.ns === RDF && (SYNTAX.has(e.local) || e.local === not)) this.fail(`${e.qname} is not allowed here`)
    return ntIri(e.ns + e.local)
  }

  private nodeElement(outer: Context, e: Element): Nt {
    const { cx, attrs } = this.context(outer, e)
    const type = this.name(e, 'li')
    const take = (local: string) => {
      const v = attrs.get(RDF + local)
      attrs.delete(RDF + local)
      return v
    }
    const id = take('ID')
    const nodeID = take('nodeID')
    const about = take('about')
    if ([id, nodeID, about].filter((x) => x !== undefined).length > 1) this.fail('more than one of rdf:ID, rdf:nodeID and rdf:about')
    this.checkPropertyAttrs(attrs)
    const s = id !== undefined ? this.id(cx, id) : nodeID !== undefined ? this.node(nodeID) : about !== undefined ? this.iri(cx, about) : this.fresh()
    if (type !== rdf('Description')) this.emit(s, rdf('type'), type)
    this.properties(cx, s, attrs)
    this.propertyElements(cx, s, e)
    return s
  }

  private propertyElements(cx: Context, s: Nt, e: Element): void {
    let li = 1
    for (const p of this.onlyElements(e)) this.propertyElement(cx, s, p, () => li++)
  }

  private propertyElement(outer: Context, s: Nt, e: Element, li: () => number): void {
    const { cx, attrs } = this.context(outer, e)
    const p = e.ns === RDF && e.local === 'li' ? rdf(`_${li()}`) : this.name(e, 'Description')
    const take = (local: string) => {
      const v = attrs.get(RDF + local)
      attrs.delete(RDF + local)
      return v
    }
    const [id, nodeID, resource, datatype, parseType, annotation, annotationNodeID] = ['ID', 'nodeID', 'resource', 'datatype', 'parseType', 'annotation', 'annotationNodeID'].map(take)
    this.checkPropertyAttrs(attrs)
    if (annotation !== undefined && annotationNodeID !== undefined) this.fail('both rdf:annotation and rdf:annotationNodeID')
    const statement = (o: Nt) => {
      this.line = e.line
      this.emit(s, p, o)
      if (id !== undefined) {
        const r = this.id(cx, id)
        this.emit(r, rdf('type'), rdf('Statement'))
        this.emit(r, rdf('subject'), s)
        this.emit(r, rdf('predicate'), p)
        this.emit(r, rdf('object'), o)
      }
      const reifier = annotation !== undefined ? this.iri(cx, annotation) : annotationNodeID !== undefined ? this.node(annotationNodeID) : undefined
      if (reifier) this.emit(reifier, rdf('reifies'), `<<( ${s} ${p} ${o} )>>`)
    }
    /** Whether an attribute only some forms of property element take is given. */
    const given = (...values: (string | undefined)[]) => values.some((v) => v !== undefined) || attrs.size > 0

    if (parseType !== undefined) {
      if (given(nodeID, resource, datatype)) this.fail('an attribute rdf:parseType does not go with')
      if (parseType === 'Resource') {
        const o = this.fresh()
        statement(o)
        this.propertyElements(cx, o, e)
      } else if (parseType === 'Collection') {
        const items = this.nodeElements(cx, e)
        const cells = items.map(() => this.fresh())
        statement(cells[0] ?? rdf('nil'))
        items.forEach((item, i) => {
          this.emit(cells[i]!, rdf('first'), item)
          this.emit(cells[i]!, rdf('rest'), cells[i + 1] ?? rdf('nil'))
        })
      } else if (parseType === 'Triple') {
        // Without the version that brings it, the property says nothing (W3C rdf12-xml-tt-01).
        if (cx.level < 2) return
        if (id !== undefined || annotation !== undefined || annotationNodeID !== undefined) this.fail('an attribute rdf:parseType="Triple" does not go with')
        const [node, ...more] = this.onlyElements(e)
        if (!node || more.length) this.fail('rdf:parseType="Triple" takes one node element')
        const outside = this.triples
        this.triples = []
        this.nodeElement(cx, node)
        const inside = new Set(this.triples.map((t) => t.join(' ')))
        this.triples = outside
        this.line = e.line
        if (inside.size !== 1) this.fail(`rdf:parseType="Triple" holds ${inside.size} triples, not one`)
        this.emit(s, p, `<<( ${[...inside][0]} )>>`)
      } else {
        // "Literal", and any type not known.
        statement(`${ntString(canonical(e.children, new Map()))}^^${rdf('XMLLiteral')}`)
      }
      return
    }

    const nodes = elements(e)
    if (nodes.length) {
      if (given(nodeID, resource, datatype)) this.fail('an attribute a property element with a node element does not take')
      this.onlyElements(e)
      if (nodes.length > 1) this.fail(`${e.qname} holds more than one node element`)
      statement(this.nodeElement(cx, nodes[0]!))
      return
    }
    const text = e.children.map((c) => (c.kind === 'text' ? c.text : '')).join('')
    if (!given(nodeID, resource)) {
      statement(datatype === undefined ? this.literal(cx, text) : `${ntString(text)}^^${this.iri(cx, datatype)}`)
      return
    }
    if (!isSpace(text) || datatype !== undefined) this.fail('an attribute a property element with text does not take')
    if (resource !== undefined && nodeID !== undefined) this.fail('both rdf:resource and rdf:nodeID')
    const o = resource !== undefined ? this.iri(cx, resource) : nodeID !== undefined ? this.node(nodeID) : this.fresh()
    this.properties(cx, o, attrs)
    statement(o)
  }
}

/**
 * An RDF/XML document as N-Triples. Blank nodes are labelled `b0`, `b1`, … whatever the document
 * calls them. IRIs and language tags are checked by the engine that loads the result.
 */
export function rdfXmlToNTriples(text: string, base = ''): string {
  // A byte order mark is not content, and every line ending is one line feed (XML 1.0, 2.11).
  const root = new XmlParser(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')).document()
  const r = new Reader()
  r.document(root, base)
  return r.triples.map((t) => t.join(' ') + ' .\n').join('')
}

/** Load an RDF/XML document into `graph`, as `Engine.load` does the formats the engine parses: all or nothing. */
export function loadRdfXml(e: Engine, text: string, base = '', graph = DEFAULT_GRAPH): number {
  return e.load(Format.NTriples, rdfXmlToNTriples(text, base), '', graph)
}
