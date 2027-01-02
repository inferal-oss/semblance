// `semblance check` (#706): what an app's graphs and host code say that Semblance does not hear, or
// has already. An unknown term is data like any other, so nothing fails when one is misspelled or
// made up; and a page built from Stack, Text and CSS works, without the keyboard, the languages, the
// themes and the phone widths the components it passed over carry. Static: it reads the Turtle and
// the files the page loads. The shapes' results come from a rendering (cli.ts).
import type { Quad, Term } from '@rdfjs/types'
import { Parser } from 'n3'
import { adapterFiles, foreignNames, markupInCode, markupInPage, markupInText, ownMarkup } from './html.ts'
import { foreignTo, ownCss, ownStyles, stylesInCode, type OwnStyle } from './style.ts'
import { NS, RDF_TYPE, RDFS_SUBCLASS, SEM } from '../ns.ts'
import { turtleSpans } from '../sources.ts'

/** Every kind of finding, in the order a report gives them: what has no effect, then what matters most to change. */
export const KINDS = ['syntax', 'render', 'unknown-term', 'retired', 'shape', 'no-rows', 'view', 'island', 'by-hand', 'exception', 'restyle', 'css', 'few-components', 'rows', 'frame', 'not-a-property'] as const

export interface CheckFinding {
  kind: (typeof KINDS)[number]
  /** An error is something said that has no effect or does not hold; a warning, something a component or property covers. */
  severity: 'error' | 'warning'
  message: string
  file?: string
  line?: number
}

export interface CheckInput {
  /** The framework's ontology, as Turtle texts. */
  ontology: string[]
  /** The app's graphs by name (a path, for those that are files). */
  graphs: Record<string, string>
  /** The scripts, stylesheets and pages the app's own page loads, by path. */
  sources?: Record<string, string>
  /** The page's root component, when known. */
  root?: string
}

/** What no build passes with (`semblance build`): a page, or a part of one, that is not Semblance's. */
export const GATE: ReadonlySet<CheckFinding['kind']> = new Set(['by-hand', 'exception', 'island', 'restyle', 'css'])

/** A component class of the app's own whose HTML or look its graph allows (um:Exception), and why. */
export interface CheckException {
  allows: string
  because: string
}

export interface CheckReport {
  findings: CheckFinding[]
  /** The HTML and looks of the app's own that it allows itself, for whoever reviews it. */
  exceptions: CheckException[]
  /** How many instances of each framework component class the graphs have, most first. */
  used: [name: string, count: number][]
}

const SEMBLANCE = 'https://semblance.dev/ns/'
const NAMESPACES: [prefix: string, ns: string][] = Object.entries(NS)
const DOMAIN = NS.rdfs + 'domain'
/** The datatypes SPARQL's isNumeric holds, which are those an order is read from. */
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'nonPositiveInteger', 'negativeInteger', 'long', 'int', 'short', 'byte', 'nonNegativeInteger', 'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte', 'positiveInteger'].map((t) => NS.xsd + t))
/** The classes any page is made of; a page of these alone uses none of the library. */
export const BASIC = new Set(['Stack', 'Text', 'Button', 'Heading', 'Link', 'Card', 'HostSlot', 'Surface'])

/** What an element built by hand has as a component. */
const BUILT_IN: Record<string, string> = {
  table: 'c:DataGrid (sort, filter, select), c:Table (a query) or c:DescriptionList (names and values)',
  dialog: 'c:Dialog, c:Drawer or c:Popover',
  select: 'c:Choice or c:Combobox',
  input: 'c:TextField, c:SearchField, c:Checkbox, c:ToggleSwitch, c:DateField, c:Slider or c:FileDrop',
  textarea: 'c:TextArea',
  button: 'c:Button, c:IconButton, c:Segmented or c:Menu',
  nav: 'c:NavList, c:Tabs, c:Breadcrumbs or c:AppBar',
  dl: 'c:DescriptionList or c:Metrics',
  progress: 'c:Progress',
  meter: 'c:Progress',
  details: 'c:Accordion',
  svg: 'the charts (c:LineChart, c:ColumnChart, …), c:Sparkline, c:GanttChart or c:Canvas',
  pre: 'c:Code with c:block true',
}

/** What a CSS property says as a property of the component (guide/README.md, "Instead of CSS"). */
const INSTEAD: [RegExp, string][] = [
  [/^(gap|row-gap|column-gap)$/, 'pos:gap'],
  [/^padding/, 'pos:inset'],
  [/^(max-)?width$|^margin/, 'pos:measure, or pos:gap on the container'],
  [/^(display|flex|grid)/, 'pos:direction, pos:layout or c:Grid (c:columns and c:minWidth, for a strip of marks too)'],
  [/^(align|justify|place)-/, 'pos:align, pos:justify'],
  [/^overflow|^(max-)?height$/, 'pos:scroll'],
  [/^position$|^top$/, 'pos:sticky'],
  [/^text-align$/, 'pos:textAlign'],
  [/^(color|background|border-color|fill)/, 'sty:tone, sty:emphasis'],
  [/^(font|letter-spacing|line-height)/, 'sty:textStyle'],
  [/^min-height$/, 'min-height on body, in CSS'],
  [/^box-shadow$/, 'sty:elevation'],
  [/^border-radius$|^--/, "the theme's tokens"],
]
const instead = (properties: Iterable<string>) => [...new Set([...properties].flatMap((p) => INSTEAD.filter(([r]) => r.test(p)).map(([, say]) => say).slice(0, 1)))]

/** A file of styles, whatever it is compiled from. */
export const STYLESHEET = /\.(css|scss|sass|less|pcss|styl)$/

/** Text to show, not a query to run. */
const SHOWN = new Set([NS.rdfs + 'label', NS.rdfs + 'comment', ...['label', 'value', 'text', 'help'].map((n) => NS.c + n)])

const list = (xs: string[], most = 4) => (xs.length > most ? `${xs.slice(0, most).join(', ')} and ${xs.length - most} more` : xs.join(', '))

/** Edit distance (two letters swapped is one edit), as far as `most`. */
function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  let before: number[] = []
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1)
    }
    before = row
    row = next
  }
  return row[b.length]!
}

const parsedOntology = new WeakMap<string[], ReturnType<typeof readOntology>>()

function readOntology(texts: string[]) {
  const quads = texts.flatMap((t) => new Parser().parse(t)) as Quad[]
  // A term that went (ontology/layers/retired.ttl) is described, but is no term: it has no effect.
  const retired = new Set(quads.filter((q) => q.predicate.value === RDF_TYPE && q.object.value === NS.sem + 'RetiredTerm').map((q) => q.subject.value))
  const renamed = new Map(quads.filter((q) => q.predicate.value === NS.mig + 'renamedTo').map((q) => [q.subject.value, q.object.value]))
  const terms = new Set(quads.map((q) => q.subject.value).filter((t) => !retired.has(t)))
  const supers = new Map<string, string[]>()
  const domains = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, k: string, v: string) => void (m.get(k) ?? m.set(k, []).get(k)!).push(v)
  const rendered = new Set<string>()
  const themes = new Set<string>()
  for (const q of quads) {
    if (q.predicate.value === RDF_TYPE && q.object.value === NS.sty + 'Theme') themes.add(q.subject.value)
    if (q.predicate.value === RDFS_SUBCLASS) push(supers, q.subject.value, q.object.value)
    if (q.predicate.value === DOMAIN || /schema\.org\/domainIncludes$/.test(q.predicate.value)) push(domains, q.subject.value, q.object.value)
    if (q.predicate.value === SEM.targets) rendered.add(q.object.value)
  }
  // A component also reads what its rules name, and what its description says it does.
  const targets = new Map(quads.filter((q) => q.predicate.value === SEM.targets).map((q) => [q.subject.value, q.object.value]))
  const implemented = new Map(quads.filter((q) => q.predicate.value === SEM.implements).map((q) => [q.subject.value, q.object.value]))
  for (const q of quads) {
    const reader = q.predicate.value === SEM.construct ? targets.get(implemented.get(q.subject.value) ?? '') : q.predicate.value === NS.rdfs + 'comment' ? q.subject.value : undefined
    if (reader) for (const m of new Set([...q.object.value.matchAll(/\bc:([a-z]\w*)/g)].map((m) => NS.c + m[1]!))) if (domains.has(m)) domains.get(m)!.push(reader)
  }
  // The framework's own collections (net:Capture) say what orders their members here.
  const sequences = new Map(quads.filter((q) => q.predicate.value === NS.ldes + 'sequencePath').map((q) => [q.subject.value, q.object.value]))
  return { terms, retired, renamed, supers, domains, rendered, themes, sequences }
}

export function checkApp({ ontology, graphs, sources = {}, root }: CheckInput): CheckReport {
  const findings: CheckFinding[] = []
  const add = (kind: CheckFinding['kind'], severity: CheckFinding['severity'], message: string, at?: { file?: string; line?: number }) =>
    void findings.push({ kind, severity, message, ...(at?.file !== undefined && { file: at.file }), ...(at?.line !== undefined && { line: at.line }) })
  const known = parsedOntology.get(ontology) ?? readOntology(ontology)
  parsedOntology.set(ontology, known)

  // --- the app's statements, and where each subject is described ---------------------------------
  const quads: { q: Quad; file: string }[] = []
  const spans = new Map<string, { file: string; line: number }>()
  const prefixes = new Map<string, string>(NAMESPACES)
  const own = new Map<string, string>()
  for (const [file, text] of Object.entries(graphs)) {
    try {
      for (const q of new Parser({ format: 'text/turtle' }).parse(text)) quads.push({ q: q as Quad, file })
    } catch (e) {
      const line = (e as { context?: { line?: number } }).context?.line
      add('syntax', 'error', (e as Error).message, { file, line })
      continue
    }
    for (const s of turtleSpans(text)) if (!spans.has(s.subject)) spans.set(s.subject, { file, line: s.from })
    for (const m of text.matchAll(/@prefix\s+([\w-]*):\s*<([^>]*)>/g)) if (!m[2]!.startsWith(SEMBLANCE)) own.set(m[2]!, m[1]!)
  }
  const at = (s: Term, file: string) => spans.get(s.value) ?? { file }
  const short = (iri: string) => {
    for (const [ns, p] of own) if (iri.startsWith(ns) && iri.length > ns.length) return `${p}:${iri.slice(ns.length)}`
    for (const [p, ns] of prefixes) if (iri.startsWith(ns) && iri.length > ns.length) return `${p}:${iri.slice(ns.length)}`
    return `<${iri}>`
  }
  const defined = new Set(quads.map(({ q }) => q.subject.value))
  const supers = new Map(known.supers)
  for (const { q } of quads) if (q.predicate.value === RDFS_SUBCLASS) supers.set(q.subject.value, [...(supers.get(q.subject.value) ?? []), q.object.value])
  const ancestors = (c: string, seen = new Set<string>()): Set<string> => {
    if (!seen.has(c)) {
      seen.add(c)
      for (const s of supers.get(c) ?? []) ancestors(s, seen)
    }
    return seen
  }
  const of = new Map<string, Quad[]>()
  for (const { q } of quads) (of.get(q.subject.value) ?? of.set(q.subject.value, []).get(q.subject.value)!).push(q)
  const values = (s: string, p: string) => (of.get(s) ?? []).filter((q) => q.predicate.value === p).map((q) => q.object)
  const types = (s: string) => values(s, RDF_TYPE).map((t) => t.value)
  const listOf = (head: Term | undefined): Term[] => {
    const out: Term[] = []
    for (let cell = head?.value; cell && cell !== NS.rdf + 'nil' && out.length < 500; cell = values(cell, NS.rdf + 'rest')[0]?.value) out.push(...values(cell, NS.rdf + 'first').slice(0, 1))
    return out
  }

  // --- terms that do not exist ---------------------------------------------------------------------
  const unknown = new Map<string, { file?: string; line?: number }>()
  const missing = (iri: string) => iri.startsWith(SEMBLANCE) && /[#/][\w-]+$/.test(iri) && !known.terms.has(iri) && !defined.has(iri) && NAMESPACES.some(([, ns]) => iri.startsWith(ns) && !/[#/]/.test(iri.slice(ns.length)))
  // What a change or a migration says (chg:, mig:) names the terms of other versions, as it should.
  const history = (p: string) => p.startsWith(NS.chg) || p.startsWith(NS.mig)
  for (const { q, file } of quads) {
    if (history(q.predicate.value)) continue
    for (const t of [q.predicate, q.object]) if (t.termType === 'NamedNode' && missing(t.value) && !unknown.has(t.value)) unknown.set(t.value, at(q.subject, file))
    // A rule's or a reaction's query names terms too.
    if (q.object.termType === 'Literal' && !SHOWN.has(q.predicate.value) && /\b(CONSTRUCT|SELECT|WHERE|ASK)\b/.test(q.object.value)) {
      // A query's own PREFIX lines come before the framework's prefixes.
      const local = new Map([...q.object.value.matchAll(/\bPREFIX\s+([\w-]*):\s*<([^>]*)>/gi)].map((m) => [m[1]!, m[2]!]))
      const query = q.object.value.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^<>\s]*>|(^|\s)#[^\n]*/g, ' ')
      for (const m of query.matchAll(/(?<![\w:?$/.-])([a-zA-Z][\w-]*):([A-Za-z][\w-]*)/g)) {
        const ns = local.get(m[1]!) ?? prefixes.get(m[1]!)
        if (ns && missing(ns + m[2]!) && !unknown.has(ns + m[2]!)) unknown.set(ns + m[2]!, at(q.subject, file))
      }
    }
  }
  for (const [iri, where] of unknown) {
    if (known.retired.has(iri)) {
      const now = known.renamed.get(iri)
      add('retired', 'error', `${short(iri)} is no longer a term of Semblance: it has no effect${now ? `. It is ${short(now)} now` : ''}; npx semblance migrate moves a graph to the names of today`, where)
      continue
    }
    const ns = NAMESPACES.map(([, n]) => n).filter((n) => iri.startsWith(n)).sort((a, b) => b.length - a.length)[0]!
    const name = iri.slice(ns.length)
    const most = Math.max(1, Math.floor(name.length / 3))
    const near = [...known.terms]
      .filter((t) => t.startsWith(SEMBLANCE) && /^[\w-]+$/.test(t.replace(/^.*[#/]/, '')))
      .map((t) => {
        const other = t.replace(/^.*[#/]/, '')
        // A class for a class, a property for a property: they differ in the case of their first letter.
        const kind = /^[A-Z]/.test(other) === /^[A-Z]/.test(name) ? 0 : 1
        return { t, d: distance(other.toLowerCase(), name.toLowerCase(), most) + kind + (t.startsWith(ns) ? 0 : 0.5) }
      })
      .filter((x) => x.d <= most)
      .sort((a, b) => a.d - b.d || (a.t < b.t ? -1 : 1))
      .slice(0, 2)
    add('unknown-term', 'error', `${short(iri)} is not a term of Semblance: it has no effect${near.length ? `. Is it ${near.map((x) => short(x.t)).join(' or ')}?` : ''}`, where)
  }

  // --- components ------------------------------------------------------------------------------------
  const isComponent = (c: string) => [...ancestors(c)].some((a) => a === SEM.Component || known.rendered.has(a))
  const components = [...of.keys()].filter((s) => types(s).some(isComponent))
  const count = new Map<string, number>()
  for (const s of components)
    for (const t of types(s)) {
      const c = t.startsWith(NS.c) ? t : [...ancestors(t)].find((a) => a.startsWith(NS.c))
      if (c && known.terms.has(c)) count.set(c.slice(NS.c.length), (count.get(c.slice(NS.c.length)) ?? 0) + 1)
    }
  const used = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))

  // A property of other components: nothing reads it here.
  const ignored = new Map<string, { subjects: string[]; classes: string[] }>()
  for (const s of components) {
    const ts = types(s)
    // A class of the app's own may have rules that read anything.
    if (!ts.every((t) => known.terms.has(t))) continue
    const up = new Set(ts.flatMap((t) => [...ancestors(t)]))
    for (const p of new Set((of.get(s) ?? []).map((q) => q.predicate.value))) {
      if (!p.startsWith(NS.c) || p === NS.c + 'dataset') continue
      const domains = known.domains.get(p)
      if (!domains?.length || domains.some((d) => up.has(d) || !isComponent(d) || d === SEM.Component)) continue
      const key = p + ' ' + ts.join(' ')
      const entry = ignored.get(key) ?? ignored.set(key, { subjects: [], classes: domains }).get(key)!
      entry.subjects.push(s)
    }
  }
  for (const [key, { subjects, classes }] of ignored) {
    const [p, ...ts] = key.split(' ')
    add('not-a-property', 'warning', `${short(p!)} is a property of ${list([...new Set(classes)].map(short), 3)}, not of ${ts.map(short).join(', ')}: it may have no effect on ${list(subjects.map(short), 3)}`, spans.get(subjects[0]!))
  }

  // A grid whose members have no number to be in order by: they are not rows, and it shows nothing.
  for (const s of components) {
    if (!types(s).some((t) => ancestors(t).has(NS.c + 'DataGrid'))) continue
    const collection = values(s, NS.c + 'collection')[0]?.value
    if (!collection) continue
    const members = values(collection, values(s, NS.c + 'memberProperty')[0]?.value ?? NS.tree + 'member')
    const order = (values(s, NS.c + 'sequenceProperty')[0] ?? values(collection, NS.ldes + 'sequencePath')[0])?.value ?? known.sequences.get(collection)
    // A member is a row only with a number for its order (as the grid's query reads it, isNumeric).
    const said = order === undefined ? [] : members.flatMap((m) => values(m.value, order))
    if (members.length && !said.some((v) => v.termType === 'Literal' && NUMERIC.has(v.datatype.value))) {
      const why = !order
        ? `${short(collection)} says no ldes:sequencePath, the property whose number orders its members`
        : said.length
          ? `the members' ${short(order)} is not a number (${list([...new Set(said.map((v) => (v.termType === 'Literal' ? `"${v.value}"` : short(v.value))))], 2)}): write it as one, 1 rather than "1"`
          : `no member of ${short(collection)} has ${short(order)}, the number that orders them`
      add('no-rows', 'error', `${short(s)} shows no rows: ${why}`, spans.get(s))
    }
  }

  // A chart of a query nothing maintains: it draws a sentence saying so.
  for (const s of components) {
    if (!types(s).some((t) => ancestors(t).has(NS.c + 'Chart'))) continue
    for (const { value: view } of values(s, NS.c + 'view'))
      if (values(view, NS.sem + 'select').length && !(types(view).includes(NS.iv + 'View') && values(view, NS.iv + 'materialize').length))
        add('view', 'error', `${short(s)} draws nothing: its view ${short(view)} is not maintained, say it is also an iv:View with iv:materialize iv:Graph`, spans.get(view) ?? spans.get(s))
  }

  // A frame in a frame: a figure or a card in a card.
  const framed = (t: string) => [NS.c + 'Card', NS.c + 'Stat'].some((f) => ancestors(t).has(f))
  const double = components.filter((s) => types(s).some((t) => ancestors(t).has(NS.c + 'Card')) && values(s, NS.c + 'content').some((x) => types(x.value).some(framed)))
  if (double.length)
    add('frame', 'warning', `${list(double.map(short), 3)} ${double.length === 1 ? 'is a card around' : 'are cards around'} another card or a c:Stat, which has its own frame: put it straight into the c:Grid or c:Stack`, spans.get(double[0]!))

  // Rows of texts by hand.
  const child = NS.c + 'children'
  const plain = new Set(['Text', 'Badge', 'Link', 'Heading', 'Money'].map((n) => NS.c + n))
  for (const s of components) {
    if (!types(s).includes(NS.c + 'Stack')) continue
    const rows = values(s, child).flatMap(listOf)
    const cells = rows.filter((r) => types(r.value).includes(NS.c + 'Stack')).map((r) => values(r.value, child).flatMap(listOf))
    const alike = cells.filter((c) => c.length >= 2 && c.length === cells[0]!.length && c.every((x) => types(x.value).some((t) => plain.has(t))))
    if (alike.length >= 3)
      add('rows', 'warning', `${short(s)} is ${alike.length} rows of ${alike[0]!.length} texts: ${alike[0]!.length === 2 ? 'c:DescriptionList or c:Metrics for names and values, ' : ''}c:DataGrid or c:Table for records, c:Timeline for events`, spans.get(s))
  }

  // --- styling that reaches into the framework -------------------------------------------------------
  const allPrefixes = new Map([...prefixes, ...[...own].map(([ns, p]) => [p, ns] as const)])
  const styles = ownStyles(quads, (t) => known.themes.has(t))
  const ownHtml = ownMarkup(quads, allPrefixes, new Set(styles.filter((o) => o.kind === 'restyle').flatMap((o) => o.of)))
  const allowed = new Set(ownHtml.allowed.map((x) => x.component))
  // A style rule is mostly a blank node: it is where its class is named.
  const styledAt = (o: OwnStyle) => {
    if (spans.has(o.subject)) return spans.get(o.subject)!
    const text = graphs[o.file] ?? ''
    const names = o.of.map((c) => short(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
    const i = names ? text.search(new RegExp(`sty:(?:appliesTo|when)\\s+(?:${names})(?![\\w-])`)) : text.search(/sty:part\s+"[^"]*(?:data-sem-|\.sem-)/)
    return { file: o.file, ...(i >= 0 && { line: text.slice(0, i).split('\n').length }) }
  }
  for (const o of styles) {
    if (o.kind === 'restyle' && o.of.length && o.of.every((c) => allowed.has(c))) continue
    const where = styledAt(o)
    const say = instead(o.properties)
    if (o.kind === 'theme') add('restyle', 'error', `${short(o.of[0]!)} is a theme that says ${list(o.properties, 5)}: a theme gives tokens, colors and fonts their values${say.length ? `. What these say is ${list(say, 5)}, on the instance` : ''}`, where)
    else {
      const what = o.of.length ? o.of.map(short).join(', ') : 'the page'
      add('restyle', 'error', `${o.rules === 1 ? 'a style rule restyles' : `${o.rules} style rules restyle`} ${o.inside ? `the inside of ${what}` : what} (${list(o.properties, 5)}) in every theme. ${say.length ? `Say ${list(say, 5)} on the instance` : 'Remove it'}; a brand is a sty:Theme that gives the tokens values`, where)
    }
  }

  // --- HTML of the app's own -----------------------------------------------------------------------
  // What host code makes belongs in an island, and there only what its adapter makes.
  const names = foreignNames(quads)
  const adapters = adapterFiles(sources, names)
  const madeOf = (tags: string[]) => {
    const has = tags.filter((t) => Object.hasOwn(BUILT_IN, t))
    return has.length ? ` Semblance has ${has.slice(0, 5).map((t) => `${BUILT_IN[t]} for <${t}>`).join('; ')}.` : ' Make it of components: c:Stack, c:Grid and c:Card for boxes, c:Heading, c:Text and c:Link for text, c:List for a list.'
  }
  const named = (tags: string[]) => list([...new Set(tags)].map((t) => `<${t}>`), 8)

  const css: { file: string; text: string; from: number }[] = []
  const ids = new Set<string>()
  /** Every kind of element the host code makes that a component is. */
  const madeByHand = new Set<string>()
  for (const [file, text] of Object.entries(sources)) {
    if (STYLESHEET.test(file)) {
      if (!adapters.has(file)) css.push({ file, text, from: 0 })
      continue
    }
    const page = file.endsWith('.html')
    if (page) {
      for (const m of text.matchAll(/(<style[^>]*>)([\s\S]*?)<\/style>/g)) css.push({ file, text: m[2]!, from: text.slice(0, m.index + m[1]!.length).split('\n').length - 1 })
      for (const m of text.matchAll(/\bid=["']?([\w-]+)/g)) ids.add(m[1]!)
    }
    const styles = page || adapters.has(file) ? undefined : stylesInCode(text)
    if (styles) add('css', 'error', `styles the page in code (${styles.how.join(', ')}): say it on the component (sty:tone, pos:gap, …) or in a sty:Theme. Only an ext:Island's adapter styles, and what is in it`, { file, line: styles.line })
    const markup = page ? markupInPage(text) : markupInCode(text, file)
    if (!markup.length) continue
    const tags = [...new Set(markup.flatMap((m) => m.tags))]
    for (const t of tags) if (Object.hasOwn(BUILT_IN, t)) madeByHand.add(t)
    if (adapters.has(file)) continue
    add('by-hand', 'error', `makes HTML by hand${tags.length ? `, ${named(tags)}` : ''} (${[...new Set(markup.map((m) => m.how))].join(', ')}).${madeOf(tags)} ${page ? 'The page holds the element Semblance is mounted in, and nothing else.' : 'Only something that exists already (an editor, a map, a design system) is made by host code, in the adapter of an ext:Island.'}`, { file, line: Math.min(...markup.map((m) => m.line)) })
  }
  const foreign = foreignTo([...adapters].map((f) => sources[f] ?? ''))
  for (const { file, text, from } of css) {
    const rules = ownCss(text, ids, foreign)
    if (!rules.length) continue
    const properties = rules.flatMap((r) => r.properties)
    const say = instead(properties)
    add('css', 'error', `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'} of CSS over the page's components (${list([...new Set(rules.flatMap((r) => r.selectors))], 4)}). The theme styles every component, in every theme, light and dark${say.length ? `. What these say is ${list(say, 6)}` : ''}; colors and fonts of a brand are a sty:Theme. CSS is for html, body and the element Semblance is mounted in, or for what an ext:Island's adapter imports`, { file, line: from + rules[0]!.line })
  }

  // Markup in a text, which is shown as written.
  for (const s of components) {
    if (types(s).some((t) => /#(Code|CodeEditor|TextArea)$/.test(t))) continue
    const shown = markupInText((of.get(s) ?? []).filter((q) => SHOWN.has(q.predicate.value)).map((q) => q.object.value).join('\n'))
    if (shown.length) add('by-hand', 'warning', `${short(s)} has ${named(shown)} in its text, which is shown as written. Inline links, keys and code are components among its c:children`, spans.get(s))
  }
  // A rule or a function of the app's own that makes elements; and elements written as data.
  const where = (x: { subject: string; file: string }) => spans.get(x.subject) ?? { file: x.file }
  for (const m of ownHtml.found) add('by-hand', 'error', `${m.component ? short(m.what) : 'the graph'} is HTML of the app's own${m.tags.length ? `, ${named(m.tags)}` : ''} (${m.how.join(', ')}).${madeOf(m.tags)} For a text or a state put together from data, subclass a component and derive its properties with a rule (sem:inputOnly)`, where(m))
  for (const x of ownHtml.wrong) add('exception', 'error', x.why === 'no reason' ? `the exception for ${short(x.component)} gives no reason: say um:because, what no component does` : `the exception for ${short(x.component)} allows nothing: its rendering makes no HTML. Remove it`, where(x))
  const exceptions = ownHtml.allowed.map((x) => ({ allows: short(x.component), because: x.because }))

  // --- how much of the library the page uses -------------------------------------------------------
  const holes = components.filter((s) => types(s).some((t) => ancestors(t).has(NS.ext + 'Island') || t === NS.c + 'HostSlot'))
  const others = used.filter(([c]) => !BASIC.has(c))
  if (holes.length && others.length < 3) {
    // The page is in there when the host code makes what several kinds of component are, or makes some and
    // the island is the page's root; an editor's or a map's adapter makes a button or two, beside the page.
    const page = madeByHand.size >= 3 || (madeByHand.size > 0 && root !== undefined && holes.includes(root))
    add('island', page ? 'error' : 'warning', `${page ? 'this page is not built with Semblance: it' : 'the interface'} is inside ${list(holes.map(short), 3)}, built in host code. An ext:Island or c:HostSlot is for something that exists already (an editor, a map). Make the page of components: they are data here, and carry the keyboard, languages, themes and phone widths`, spans.get(holes[0]!))
  }
  const total = used.reduce((n, [, k]) => n + k, 0)
  const basic = used.filter(([c]) => BASIC.has(c)).reduce((n, [, k]) => n + k, 0)
  if (total >= 12 && basic / total > 0.7)
    add('few-components', 'warning', `${Math.round((100 * basic) / total)}% of the page is ${list(used.filter(([c]) => BASIC.has(c)).map(([c]) => c), 5)}. For each thing the page shows or asks for, look for its component`)
  return { findings, used, exceptions }
}
