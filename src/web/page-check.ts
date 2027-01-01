// The page says what on it is not Semblance's (#731): in a development build, `mount` looks at the page it
// rendered and, when a part of it is HTML of the app's own, puts a banner over it that says which, and
// what to do. For whoever looks at the page, a person or an agent, in a screenshot or as text: the banner
// is in the document, first in the body, not in a shadow root and not only in the console.
//
// It reads what the command (`semblance check`) cannot: what host code put on the page, however it did.
// The command reads what this cannot: the files. Both read the app's graphs (src/check/html.ts).
//
// The banner is made by hand: it is a tool's, shown where the app's own rendering is what is wrong, and it
// must not change the app's graph. It is gone once nothing is wrong, and never in a production build.
import { Parser } from 'n3'
import type { Quad } from '@rdfjs/types'
import { ownMarkup } from '../check/html.ts'
import { EXT, NS } from '../ns.ts'
import type { DomRenderer } from '../render/dom.ts'
import type { GraphStore } from '../store/types.ts'
import { exceptionFor, readAllowed, surveyUnmanaged, type UnmanagedOptions } from './unmanaged.ts'

/** A part of the page that is HTML of the app's own. */
export interface Violation {
  /** What it is, and where: an element's path, or a component class. */
  what: string
  /** What to do about it. */
  fix: string
}

/** The banner's element, and the attribute of the page's root that says how many violations there are. */
export const VIOLATIONS_TAG = 'sem-violations'
export const VIOLATIONS_ATTRIBUTE = 'data-sem-violations'

/** Kinds of element that a component of Semblance is: an island that makes several of them is a page, not a widget. */
const PARTS = 'table, dialog, select, input, textarea, button, nav, header, form, dl, details, ul, h1, h2'
/** What a page of nothing else is made of: as src/check/check.ts BASIC. */
const BASIC = new Set(['stack', 'text', 'button', 'heading', 'link', 'card', 'host-slot', 'surface', 'sem-island'])

const LOOK = 'Find the component in node_modules/@semblance-dev/semblance/guide/README.md'

/** The app's graphs, as far as they say what is rendered; read once. */
export function graphViolations(graphs: readonly string[]): Violation[] {
  const quads = graphs.flatMap((text) => {
    try {
      return (new Parser().parse(text) as Quad[]).map((q) => ({ q, file: 'the graph' }))
    } catch {
      return []
    }
  })
  const own = new Map(Object.entries(NS).map(([p, ns]) => [p, ns as string]))
  for (const text of graphs) for (const m of text.matchAll(/@?prefix\s+([\w-]*):\s*<([^>]*)>/gi)) own.set(m[1]!, m[2]!)
  const short = (iri: string) => iri.replace(/^.*[#/]/, '')
  const { found, wrong } = ownMarkup(quads, own)
  return [
    ...found.map((m) => ({
      what: m.component ? `the component ${short(m.what)} renders HTML of its own${m.tags.length ? `: ${m.tags.map((t) => `<${t}>`).join(' ')}` : ''}` : `the graph has elements as data: ${m.tags.map((t) => `<${t}>`).join(' ')}`,
      fix: `Make it of Semblance's components, or subclass one and derive its properties with a rule. ${LOOK}`,
    })),
    ...wrong.map((x) => ({ what: `the um:Exception for ${short(x.component)} ${x.why === 'no reason' ? 'gives no reason' : 'allows nothing'}`, fix: 'Say why in um:because, or remove it.' })),
  ]
}

/** What host code put on the page outside an island, and an island that holds the page. */
export function pageViolations(renderer: DomRenderer, root: string, store: GraphStore, options?: UnmanagedOptions): Violation[] {
  const { findings } = surveyUnmanaged(renderer.host, options)
  const allowed = readAllowed(store)
  const out: Violation[] = []
  for (const f of findings) {
    // The framework's own effects mark what they draw (a tooltip, a connector).
    if (f.category === 'host-code' && !f.reason.startsWith('data-sem-') && !/^\.?sem-/.test(f.reason) && !exceptionFor(f, allowed.exceptions))
      out.push({
        what: `${f.path} (${f.elements} ${f.elements === 1 ? 'element' : 'elements'}) was put on the page by host code`,
        fix: `Make it of Semblance's components, in the graph. ${LOOK}. Only something that exists already (an editor, a map) is made by host code, in an ext:Island`,
      })
  }
  const components = new Set([...renderer.host.querySelectorAll('[data-sem-c]')].map((el) => el.getAttribute('data-sem-c')!).filter((c) => !BASIC.has(c)))
  const rootIsIsland = store.match(null, store.factory.namedNode(EXT.island), store.factory.namedNode(root)).length > 0
  for (const f of findings) {
    if (f.category !== 'island') continue
    const parts = new Set([...(f.element.matches(PARTS) ? [f.element] : []), ...f.element.querySelectorAll(PARTS)].map((el) => el.localName))
    if (rootIsIsland ? parts.size > 0 : parts.size >= 3 && components.size < 3)
      out.push({ what: `the ${f.reason} holds the page: ${[...parts].map((t) => `<${t}>`).join(' ')}`, fix: `An island is for one thing that exists already, not for the page. Make these of Semblance's components. ${LOOK}` })
  }
  return out
}

/** The banner's text: what an agent reads from the page is all it needs to put it right. */
export const violationText = (violations: readonly Violation[]): string[] => [
  `Semblance: this page breaks ${violations.length === 1 ? 'a rule' : `${violations.length} rules`}. It is not finished, and its build fails.`,
  ...violations.map((v) => `${v.what}. ${v.fix}.`.replace(/\.\.$/, '.')),
  'Then run: npx semblance check',
]

/** Show them on the page, or take the banner away when there are none. */
export function showViolations(doc: Document, violations: readonly Violation[], within?: Element): void {
  const old = doc.querySelector(VIOLATIONS_TAG)
  if (!violations.length) {
    old?.remove()
    doc.documentElement.removeAttribute(VIOLATIONS_ATTRIBUTE)
    return
  }
  const [title, ...rest] = violationText(violations)
  doc.documentElement.setAttribute(VIOLATIONS_ATTRIBUTE, String(violations.length))
  const banner = old ?? doc.createElement(VIOLATIONS_TAG)
  banner.setAttribute('role', 'alert')
  banner.setAttribute('lang', 'en')
  banner.setAttribute('dir', 'ltr')
  banner.setAttribute('style', 'all:initial;display:block;position:sticky;top:0;z-index:2147483647;box-sizing:border-box;max-height:50vh;overflow:auto;padding:16px 20px;background:#b00020;color:#fff;font:14px/1.5 system-ui,sans-serif')
  const line = (tag: string, text: string, style: string) => {
    const el = doc.createElement(tag)
    el.setAttribute('style', 'all:unset;display:block;' + style)
    el.textContent = text
    return el
  }
  banner.replaceChildren(line('strong', title!, 'font-weight:700;font-size:16px'), ...rest.map((t) => line('p', t, 'margin-top:8px;overflow-wrap:anywhere')))
  if (old) return
  // Semblance rendered into the body itself: what is in it is the renderer's.
  if (doc.body === within) doc.documentElement.insertBefore(banner, doc.body)
  else doc.body.prepend(banner)
}

export interface PageCheckOptions {
  renderer: DomRenderer
  store: GraphStore
  root: string
  graphs: readonly string[]
  /** What is visible (a test's, without layout). */
  survey?: UnmanagedOptions
  /** Least time between two looks at the page, in ms (default 500). */
  every?: number
}

/** Look at the page now, and after it changes, whether a rendering or host code changed it. Returns what stops it. */
export function checkPage(opts: PageCheckOptions): { look(): Violation[]; stop(): void } {
  const { renderer, store, root } = opts
  const doc = renderer.host.ownerDocument
  const said = graphViolations(opts.graphs)
  let last = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = () => {
    const violations = [...said, ...pageViolations(renderer, root, store, opts.survey)]
    const text = violationText(violations).join('\n')
    if (text !== last) {
      last = text
      showViolations(doc, violations, renderer.host)
      if (violations.length) console.error(text)
    }
    return violations
  }
  const soon = () => {
    timer ??= setTimeout(() => {
      timer = undefined
      look()
    }, opts.every ?? 500)
  }
  const Observer = doc.defaultView?.MutationObserver
  const observer = Observer && new Observer(soon)
  observer?.observe(renderer.host, { childList: true, subtree: true })
  soon()
  return {
    look,
    stop() {
      clearTimeout(timer)
      observer?.disconnect()
      showViolations(doc, [])
    },
  }
}
