// The HTML an app writes itself (#731): in its host code, its page's file, its rules and its data.
// Semblance's page is made of components, so each of these is a violation. HTML from host code belongs in an
// island (ext:Island), whose adapter may make it; a component class's own rendering may make it when the
// graph gives the reason (um:Exception with um:component and um:because). Static and by pattern: it reads
// code as text, so it finds what one writes, not what one hides; the page's own check (src/web/page-check.ts)
// looks at what came of it, and shares ownMarkup with the command.
import type { Quad } from '@rdfjs/types'
import { EXT, NS, RDF_TYPE, RDFS_SUBCLASS, SEM } from '../ns.ts'
import { TAG_NAMES } from '../vocab/rdfhtml.generated.ts'
import { SVG_TAG_NAMES } from '../vocab/svg.ts'

const TAGS: ReadonlySet<string> = new Set([...Object.values(TAG_NAMES), 'svg'])
/** Elements that are not the interface: what loads it, or holds it. */
const UNSEEN = new Set(['html', 'head', 'body', 'title', 'base', 'meta', 'link', 'script', 'style', 'template', 'noscript'])
/** The element an RDF class is (`rdfhtml:Table` is `table`), if it is one. */
export const elementOf = (iri: string): string | undefined =>
  iri.startsWith(NS.rdfhtml) ? TAG_NAMES[iri.slice(NS.rdfhtml.length)] : iri.startsWith(NS.svg) ? SVG_TAG_NAMES[iri.slice(NS.svg.length)] : undefined

/** Blanks comments, keeping line numbers; strings stay, since a URL in one has `//`. */
function withoutComments(text: string): string {
  return text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\*[\s\S]*?\*\/|(?<=^|[\s;{}(),])\/\/[^\n]*/gm, (m) => (m.startsWith('/') ? m.replace(/[^\n]/g, ' ') : m))
}

export interface Markup {
  /** The elements made, as far as the text says; a way of making them where it does not. */
  tags: string[]
  how: string
  line: number
}

const SINKS: [RegExp, string][] = [
  // Emptying an element makes nothing.
  [/\.(?:inner|outer)HTML\s*\+?=(?!=)(?!\s*(?:''|""|``)\s*(?:[;,)\n}]|$))/g, 'innerHTML'],
  [/\binsertAdjacentHTML\s*\(/g, 'insertAdjacentHTML'],
  [/\.setHTML(?:Unsafe)?\s*\(/g, 'setHTML'],
  [/\bcreateContextualFragment\s*\(/g, 'createContextualFragment'],
  [/\bparseFromString\s*\([^;]*?['"`]text\/html['"`]/g, 'DOMParser'],
  [/\bdocument\.write(?:ln)?\s*\(/g, 'a write to the document'],
  [/\bdangerouslySetInnerHTML\b/g, 'dangerouslySetInnerHTML'],
  [/\b(?:html|svg)`/g, 'an html`…` template'],
]

/** What HTML a script of the app makes, by each way it does; `file` says whether it may hold JSX. */
export function markupInCode(source: string, file: string): Markup[] {
  const text = withoutComments(source)
  const lineAt = (i: number) => text.slice(0, i).split('\n').length
  const out: Markup[] = []
  const written = [...new Set([...text.matchAll(/<([a-zA-Z][\w-]*)(?=[\s>/])/g)].map((m) => m[1]!.toLowerCase()).filter((t) => TAGS.has(t) && !UNSEEN.has(t)))]
  for (const [pattern, how] of SINKS) {
    const first = [...text.matchAll(pattern)][0]
    if (first) out.push({ tags: written, how, line: lineAt(first.index) })
  }
  const made = new Map<string, number>()
  let any: number | undefined
  for (const m of text.matchAll(/\bcreateElement(?:NS)?\s*(?:<[^>()]*>)?\(\s*((?:[^'"`(),]*,\s*)?|['"][^'"]*\/svg['"]\s*,\s*)(['"`]([\w-]+)['"`]|[\w$.[\]]+)/g)) {
    const tag = m[3]?.toLowerCase()
    if (tag === undefined) {
      // React.createElement(App): a component, not an element.
      if (!/^(?:[A-Z]|[\w$]+\.[A-Z])/.test(m[2]!)) any ??= lineAt(m.index)
    } else if (!UNSEEN.has(tag) && !(tag === 'a' && /\.download\b/.test(text)) && !made.has(tag)) made.set(tag, lineAt(m.index))
  }
  if (made.size) out.push({ tags: [...made.keys()], how: 'createElement', line: Math.min(...made.values()) })
  if (any !== undefined) out.push({ tags: [], how: 'createElement of a name it is given', line: any })
  if (/\.[jt]sx$/.test(file)) {
    const jsx = [...text.matchAll(/(?<![\w$)\]])<([a-z][\w-]*)(?=[\s>/])/g)].filter((m) => TAGS.has(m[1]!) && !UNSEEN.has(m[1]!))
    if (jsx.length) out.push({ tags: [...new Set(jsx.map((m) => m[1]!))], how: 'JSX', line: lineAt(jsx[0]!.index) })
  }
  return out
}

/** What the page's own file shows beside the element Semblance is mounted in. */
export function markupInPage(source: string): Markup[] {
  const text = source.replace(/<!--[\s\S]*?-->|<(script|style|template|noscript|head)\b[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, ' '))
  // A mount point, and what wraps it, hold nothing of their own.
  const shown = [...text.matchAll(/<([a-zA-Z][\w-]*)(?=[\s>/])/g)].filter((m) => TAGS.has(m[1]!.toLowerCase()) && !UNSEEN.has(m[1]!.toLowerCase()) && !/^(div|main)$/i.test(m[1]!))
  if (!shown.length) return []
  return [{ tags: [...new Set(shown.map((m) => m[1]!.toLowerCase()))], how: 'markup', line: text.slice(0, shown[0]!.index).split('\n').length }]
}

/**
 * The elements a CONSTRUCT makes: those its template types, by any prefix or a whole IRI, and, when the
 * type is a variable, those its WHERE names. `says` is whether it writes text of its own.
 */
export function markupInQuery(query: string, prefixes: ReadonlyMap<string, string>): { elements: string[]; says: boolean } {
  const bare = query.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""').replace(/<[^<>\s]*>|(^|\s)#[^\n]*/g, (m) => (m.startsWith('<') ? m : ' '))
  const all = new Map(prefixes)
  for (const m of bare.matchAll(/\bPREFIX\s+([\w-]*):\s*<([^>]*)>/gi)) all.set(m[1]!, m[2]!)
  const resolve = (term: string) => {
    if (term.startsWith('<')) return term.slice(1, -1)
    const at = term.indexOf(':')
    const ns = all.get(term.slice(0, at))
    return ns === undefined ? '' : ns + term.slice(at + 1)
  }
  const TERM = /<[^<>\s]+>|(?<![\w?$:])[\w-]*:[\w-]+/g
  const elements: string[] = []
  let says = false
  for (const m of bare.matchAll(/\bCONSTRUCT\s*\{([^{}]*)\}\s*(?:WHERE\b)?/gi)) {
    const template = m[1]!
    const where = bare.slice(m.index + m[0].length)
    // `a X , Y` and `rdf:type X`: the objects up to the next predicate or subject.
    for (const t of template.matchAll(/(?:(?<=\s)a|rdf:type|<http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#type>)\s+([^;.]*(?:\.\w[^;.]*)*)/g)) {
      for (const x of t[1]!.matchAll(TERM)) {
        const e = elementOf(resolve(x[0]))
        if (e) elements.push(e)
      }
      if (/[?$]\w/.test(t[1]!)) for (const x of where.matchAll(TERM)) {
        const e = elementOf(resolve(x[0]))
        if (e) elements.push(e)
      }
    }
    for (const x of template.matchAll(TERM)) if (resolve(x[0]) === NS.rdfhtml + 'data') says = true
  }
  return { elements, says }
}

/** One box around other components, with no text of its own: a composition, not markup. */
export const isWrapper = (elements: string[], says: boolean) => !says && elements.length <= 1 && elements.every((e) => /^(div|span|section)$/.test(e))

/** Markup in a text a component shows (an element with its end, not a tag one writes about): it is shown as written. */
export const markupInText = (text: string) => [...new Set([...text.matchAll(/<([a-z][\w-]*)(?:\s[^<>]*)?>[^<]*(?:<(?!\/\1>)[^<]*)*<\/\1>/g)].map((m) => m[1]!).filter((t) => TAGS.has(t)))]

/** HTML the app's graphs make themselves: a component class whose rendering does, a rule's own, or elements as data. */
export interface OwnMarkup {
  /** The component class (or the rule, where it renders none), or the file of elements as data. */
  what: string
  component: boolean
  tags: string[]
  how: string[]
  /** What says it first, and where. */
  subject: string
  file: string
}

export interface OwnMarkupReport {
  found: OwnMarkup[]
  /** Component classes whose rendering an exception allows, and why. */
  allowed: { component: string; because: string }[]
  /** Exceptions that allow nothing, or give no reason. */
  wrong: { component: string; why: 'no reason' | 'allows nothing'; subject: string; file: string }[]
}

/**
 * What the app's graphs render in HTML of their own, less what an exception gives a reason for. `styled`
 * are the classes the app restyles (style.ts): an exception may be for that.
 */
export function ownMarkup(quads: readonly { q: Quad; file: string }[], prefixes: ReadonlyMap<string, string>, styled: ReadonlySet<string> = new Set()): OwnMarkupReport {
  const of = new Map<string, Quad[]>()
  for (const { q } of quads) (of.get(q.subject.value) ?? of.set(q.subject.value, []).get(q.subject.value)!).push(q)
  const values = (s: string, p: string) => (of.get(s) ?? []).filter((q) => q.predicate.value === p).map((q) => q.object.value)
  const renderings = (rule: string) => values(rule, SEM.implements)
  const targetOf = (rule: string) => renderings(rule).flatMap((r) => values(r, SEM.targets))[0]
  const inputOnly = (r: string) => values(r, NS.sem + 'inputOnly').includes('true')
  const twins = new Set(quads.filter(({ q }) => q.predicate.value === SEM.construct).flatMap(({ q }) => renderings(q.subject.value)))
  const by = new Map<string, OwnMarkup>()
  const add = (what: string, component: boolean, tags: string[], how: string, subject: string, file: string) => {
    const entry = by.get(what) ?? by.set(what, { what, component, tags: [], how: [], subject, file }).get(what)!
    entry.tags = [...new Set([...entry.tags, ...tags])]
    if (!entry.how.includes(how)) entry.how.push(how)
  }
  const exceptions: { component: string; because?: string; subject: string; file: string }[] = []
  for (const { q, file } of quads) {
    const s = q.subject.value
    if (q.object.termType === 'Literal') {
      if (!/#(?:label|comment|value|text|help)$/.test(q.predicate.value) && /\bCONSTRUCT\b/.test(q.object.value)) {
        const { elements, says } = markupInQuery(q.object.value, prefixes)
        if (elements.length && !isWrapper(elements, says)) add(targetOf(s) ?? s, true, elements, 'a rule', s, file)
      }
      // A function's SPARQL twin says what it makes; one without is taken to render, unless its rendering
      // only derives the component's properties (sem:inputOnly).
      const target = q.predicate.value === SEM.function ? targetOf(s) : undefined
      if (target && !renderings(s).some((r) => inputOnly(r) || twins.has(r))) add(target, true, [], `the function "${q.object.value}"`, s, file)
    } else if (q.predicate.value === RDF_TYPE) {
      const element = elementOf(q.object.value)
      if (element) add(file, false, [element], 'elements as data', s, file)
      if (q.object.value === NS.um + 'Exception') for (const component of values(s, NS.um + 'component')) exceptions.push({ component, because: values(s, NS.um + 'because').find((b) => b.trim())?.trim(), subject: s, file })
    }
  }
  const report: OwnMarkupReport = { found: [], allowed: [], wrong: [] }
  const allowed = new Set<string>()
  for (const { component, because, subject, file } of exceptions) {
    if (because === undefined) report.wrong.push({ component, why: 'no reason', subject, file })
    else if (!by.get(component)?.component && !styled.has(component)) report.wrong.push({ component, why: 'allows nothing', subject, file })
    else allowed.add(component), report.allowed.push({ component, because })
  }
  report.found = [...by.values()].filter((m) => !allowed.has(m.what))
  return report
}

/** The islands the app's graphs have on the page or in a class: the widgets and tags an adapter may be for, and whether a library draws components. */
export function foreignNames(quads: readonly { q: Quad }[]): { widgets: Set<string>; tags: Set<string>; hosted: boolean } {
  const said = (p: string) => new Set(quads.filter(({ q }) => q.predicate.value === p).map(({ q }) => q.object.value))
  return { widgets: said(EXT.widget), tags: said(EXT.tag), hosted: quads.some(({ q }) => q.predicate.value === RDFS_SUBCLASS && q.object.value === EXT.Hosted) }
}

/**
 * The files whose HTML is an island's: one that defines a custom element an island names, or a widget
 * (mount and destroy, by a name an island gives) or a hosted library's components; and what those import.
 */
export function adapterFiles(sources: Readonly<Record<string, string>>, names: ReturnType<typeof foreignNames>): Set<string> {
  const files = Object.keys(sources)
  const imports = (file: string) =>
    [...sources[file]!.matchAll(/(?:from|import)\s*\(?\s*['"]((?:\.{1,2}|[@~]?)\/[^'"]+)['"]/g)].flatMap((m) => {
      const parts = m[1]!.startsWith('.') ? [...file.split('/').slice(0, -1), ...m[1]!.split('/')] : m[1]!.replace(/^[@~]?\//, '').split('/')
      const path = parts.reduce<string[]>((at, p) => (p === '.' ? at : p === '..' && at.length && at.at(-1) !== '..' ? at.slice(0, -1) : [...at, p]), []).join('/').replace(/\.[jt]sx?$/, '')
      return files.filter((f) => [path, path + '/index', 'src/' + path].includes(f.replace(/\.[jt]sx?$/, '')))
    })
  const out = new Set<string>()
  const take = (file: string) => {
    if (out.has(file)) return
    out.add(file)
    for (const f of imports(file)) take(f)
  }
  for (const file of files) {
    if (!/\.[mc]?[jt]sx?$/.test(file)) continue
    const text = withoutComments(sources[file]!)
    const defines = [...text.matchAll(/customElements\s*\.\s*define\(\s*['"`]([\w-]+)['"`]/g)].some((m) => names.tags.has(m[1]!))
    const widget = names.widgets.size > 0 && /\bmount\s*(?:\(|:|=)/.test(text) && /\bdestroy\b/.test(text)
    // The page's own script registers the adapters, and imports the rest of the app too: only what it makes itself is theirs.
    if (defines || widget) /\bwidgets\s*:/.test(text) ? out.add(file) : take(file)
    if (names.hosted) for (const m of text.matchAll(/\bcomponents\b[^;]*?from\s*['"]([^'"]+)['"]/g)) for (const f of imports(file)) if (m[1]!.replace(/\.[jt]sx?$/, '').endsWith(f.replace(/^.*\//, '').replace(/\.[jt]sx?$/, ''))) take(f)
  }
  return out
}
