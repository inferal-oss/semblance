// The styles an app puts over Semblance's components itself (#732): in a stylesheet, in its host code, and
// in its graph. The theme styles every component, in every theme, light and dark, at every width and in
// every language; a rule over one holds in the theme it was written against. What an app may say:
//
//   the page's frame (html, body, the element Semblance is mounted in) and its fonts, in CSS;
//   an island's own stylesheet, which its adapter imports;
//   a brand, as a sty:Theme that gives tokens, colors and fonts their values, and sty:StyleRules under it;
//   the look of what it renders itself: a class with a rendering of its own, or an island.
//
// A subclass of a component is that component, so restyling one is no way around. Static and by pattern,
// like html.ts; the page's own check (src/web/page-check.ts) shares this and looks at the page's sheets.
import type { Quad } from '@rdfjs/types'
import { EXT, NS, RDF_TYPE, RDFS_SUBCLASS, SEM, STY } from '../ns.ts'

const REACHES = /data-sem-|\.sem-/
const SEMBLANCE = 'https://semblance.dev/ns/'
const line = (text: string, i: number) => text.slice(0, i).split('\n').length

/** A rule of a stylesheet: each selector it is for, the properties it sets, and its line. */
export interface CssRule {
  selectors: string[]
  properties: string[]
  line: number
}

/** The style rules of a stylesheet, those nested in at-rules and in other rules too. */
export function cssRules(source: string): CssRule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|url\([^)]*\)/g, (m) => (/^["']/.test(m) ? '"' + m.slice(1, -1).replace(/[{};]/g, '_') + '"' : m.replace(/[^\n]/g, m.startsWith('url') ? '_' : ' ')))
  const out: CssRule[] = []
  /** `rule` is the rule the block is of; undefined in an at-rule at the top. */
  const block = (from: number, rule: CssRule | undefined, skip: boolean): number => {
    let start = from
    const property = (end: number) => {
      const name = /^\s*([\w-]+)\s*:/.exec(text.slice(start, end))?.[1]
      if (name && rule) rule.properties.push(name)
    }
    for (let i = from; i < text.length; i++) {
      const c = text[i]
      if (c === ';') property(i), (start = i + 1)
      else if (c === '}') return property(i), i
      else if (c === '{') {
        const head = text.slice(start, i).trim()
        const at = /^@([\w-]+)/.exec(head)?.[1]
        let inner = rule
        if (!at && !skip) {
          const nested = head.split(/,(?![^(]*\))/).map((s) => s.trim())
          inner = { selectors: rule ? rule.selectors.flatMap((p) => nested.map((s) => (s.includes('&') ? s.replaceAll('&', p) : `${p} ${s}`))) : nested, properties: [], line: line(text, start + text.slice(start).search(/\S/)) }
          out.push(inner)
        }
        // Keyframes' steps and a font's description are not rules for elements.
        i = block(i + 1, inner, skip || /keyframes$|^font-face$|^property$|^counter-style$|^page$/.test(at ?? ''))
        start = i + 1
      }
    }
    return text.length
  }
  for (let i = 0; i < text.length; i++) i = block(i, undefined, false)
  return out.filter((r) => r.properties.length)
}

/** Whether a selector is for the page's frame only: html, body, or an element of the page's file, by its id. */
export const isFrame = (selector: string, ids: ReadonlySet<string>) =>
  selector.split(/[\s>]+/).every((s) => /^(html|body|:root)(?![\w-])(::?[\w-]+(\([^)]*\))?|\[[^\]]*\]|\.[\w-]+)*$/.test(s) || ids.has(s.replace(/^(div|main)?#/, '')))

/** The rules that style more than the page's frame, or set a token of the theme. */
export const ownCss = (css: string, ids: ReadonlySet<string>, isForeign: (selector: string) => boolean = () => false): CssRule[] =>
  cssRules(css).filter((r) => r.properties.some((p) => p.startsWith('--sem-')) || !(isReset(r.properties) || r.selectors.every((s) => isFrame(s, ids) || isForeign(s))))

/** Semblance's components are sized this way already. */
export const isReset = (properties: readonly string[]) => properties.every((p) => p === 'box-sizing')

/** Selectors for what the adapters make: every class in one is named in an adapter's source (a modifier, `.a--b`, by its block). */
export function foreignTo(adapters: readonly string[]): (selector: string) => boolean {
  const text = adapters.join('\n')
  return (selector) => {
    const classes = [...selector.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]!.replace(/(--|__).*$/, ''))
    return classes.length > 0 && !REACHES.test(selector) && classes.every((c) => new RegExp(`(?<![\\w-])${c}(?![a-zA-Z0-9])`).test(text))
  }
}

const WAYS: [RegExp, string][] = [
  // The document's own element and body are the page's frame.
  [/(?<!\b(?:documentElement|body))\.style\s*(?:\.\s*(?:setProperty\s*\(|[\w$]+\s*=(?!=))|\[[^\]]+\]\s*=(?!=)|=(?!=))/g, 'inline styles'],
  [/\bsetAttribute\s*\(\s*['"`]style['"`]/g, 'inline styles'],
  [/\.(?:insertRule|replaceSync|addRule)\s*\(/g, 'a stylesheet made in code'],
  [/\badoptedStyleSheets\b|\bnew\s+CSSStyleSheet\b/g, 'a stylesheet made in code'],
  [/\bcreateElement\s*\(\s*['"`]style['"`]/g, 'a stylesheet made in code'],
  [/<style[\s>]/g, 'a stylesheet made in code'],
]

/** The ways a script of the app styles what is on the page. */
export function stylesInCode(source: string): { how: string[]; line: number } | undefined {
  const text = source.replace(/\/\*[\s\S]*?\*\/|(?<=^|[\s;{}(),])\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '))
  const found = WAYS.flatMap(([pattern, how]) => [...text.matchAll(pattern)].slice(0, 1).map((m) => ({ how, line: line(text, m.index) })))
  return found.length ? { how: [...new Set(found.map((f) => f.how))], line: Math.min(...found.map((f) => f.line)) } : undefined
}

/** What a theme may set besides tokens (`--…`), as Semblance's own do: colors and fonts. */
const OF_A_THEME = /^(--.*|color|background(-.*)?|accent-color|color-scheme|font-family|font-feature-settings|font-variant-.*)$/

/** Styles in the app's graphs that go over Semblance's components. */
export interface OwnStyle {
  kind: 'restyle' | 'theme'
  /** The classes, or the theme; for a rule on no class, the values it is for (sty:when). */
  of: string[]
  /** It reaches into what a component renders, by a selector. */
  inside: boolean
  rules: number
  properties: string[]
  subject: string
  file: string
}

/** `isTheme` knows the framework's themes; the app's own are in its graphs. */
export function ownStyles(quads: readonly { q: Quad; file: string }[], isTheme: (iri: string) => boolean): OwnStyle[] {
  const of = new Map<string, Quad[]>()
  for (const { q } of quads) (of.get(q.subject.value) ?? of.set(q.subject.value, []).get(q.subject.value)!).push(q)
  const values = (s: string, p: string) => (of.get(s) ?? []).filter((q) => q.predicate.value === p).map((q) => q.object.value)
  // A class with a rendering of its own looks as it says (its HTML is html.ts's to refuse).
  const rendersItself = new Set(quads.filter(({ q }) => q.predicate.value === SEM.targets && !values(q.subject.value, NS.sem + 'inputOnly').includes('true')).map(({ q }) => q.object.value))
  /* A subclass of a component is that component. */
  const isComponent = (c: string, seen = new Set<string>()): boolean => {
    if (c.startsWith(SEMBLANCE)) return c !== SEM.Component && !c.startsWith(foreign)
    if (seen.has(c) || rendersItself.has(c)) return false
    return seen.add(c), values(c, RDFS_SUBCLASS).some((s) => isComponent(s, seen))
  }
  const foreign = EXT.Island.replace(/[^#/]*$/, '')
  const isIsland = (c: string, seen = new Set<string>()): boolean => c.startsWith(foreign) || (!seen.has(c) && (seen.add(c), values(c, RDFS_SUBCLASS).some((s) => isIsland(s, seen))))
  const themed = (t: string) => isTheme(t) || values(t, RDF_TYPE).includes(NS.sty + 'Theme')
  const declared = (s: string) => values(s, NS.sty + 'declares').flatMap((d) => values(d, NS.sty + 'property'))
  const by = new Map<string, OwnStyle>()
  for (const { q, file } of quads) {
    if (q.predicate.value !== RDF_TYPE) continue
    const s = q.subject.value
    if (q.object.value === STY.StyleRule) {
      // What a theme says of a component is the theme's to say.
      if (values(s, NS.sty + 'when').some(themed)) continue
      const targets = values(s, NS.sty + 'appliesTo')
      if (targets.length && targets.every((t) => isIsland(t))) continue
      const components = targets.filter((t) => isComponent(t))
      const selectors = [...values(s, NS.sty + 'part'), ...values(s, NS.sty + 'state')]
      const inside = selectors.some((x) => REACHES.test(x)) || (components.length > 0 && values(s, NS.sty + 'part').length > 0)
      if (!components.length && !inside && targets.length) continue
      const what = components.length ? components : targets.length ? targets : values(s, NS.sty + 'when')
      const key = what.join(' ')
      const entry = by.get(key) ?? by.set(key, { kind: 'restyle', of: what, inside: false, rules: 0, properties: [], subject: s, file }).get(key)!
      entry.rules++
      entry.inside ||= inside
      entry.properties = [...new Set([...entry.properties, ...declared(s)])]
    } else if (q.object.value === NS.sty + 'Theme') {
      const other = [...new Set(declared(s).filter((p) => !OF_A_THEME.test(p)))]
      if (other.length) by.set('theme ' + s, { kind: 'theme', of: [s], inside: false, rules: 1, properties: other, subject: s, file })
    }
  }
  return [...by.values()]
}
