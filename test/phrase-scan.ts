import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Parser } from 'n3'
import { NS } from '../src/ns.ts'
import { ONTOLOGY_FILES } from '../src/ontology.ts'
import { literals } from './ts-literals.ts'

// What a component says of its own accord is a c:Phrase (AGENTS.md, rule 7): its text in English,
// Ukrainian, German and Arabic, read by the SPARQL rule (l10n:of/l10n:name, else the English label)
// and by its function twin (util.say) alike. A rule template or a twin that writes English words
// as a string literal leaves them untranslated in every language, on both sides, so parity holds
// and nothing else notices. This finds them: the words in string literals of the rules' SPARQL and
// of the twins' source, apart from what is not words to a reader (key names as ARIA and key
// bindings spell them, commands, code) and the prose that stays English (docs, the performance report).

const SEM = NS.sem
/** Looks like text for a reader: words with a space or punctuation between them, or a sentence's end. */
const sentence = (s: string) => /\p{L}{2,}[ ,.;:…·'’?!()]+\p{L}/u.test(s) || /\p{L}{2,}[.…]$/u.test(s)
/** Not text: class lists, formats, prefixed names, IRIs, CSS and selectors. */
const code = (s: string) =>
  /^ ?(sem-|language-)|^#|=|^[\w-]+:[\w:-]*\s*$|\s--\w|\b(SELECT|WHERE)\b|^https?:|^\^|\d(px|em|rem)\b|\b(var|calc|clamp|repeat)\(|\{[^}]*;|^\(prefers-|\b[A-Z]+\(|\w+:\w+,/.test(s) ||
  /^[\w-]+(, [\w-]+)+$/.test(s) || /^ ?(ms|KiB|MiB)$/.test(s) ||
  // the rest of an inline style after a number ("px; top: "), SPARQL, a command
  /^(px|em|rem|%)[;)]/.test(s) || /\{[^}]*\?\w/.test(s) || /^\s*semblance [a-z]+$/.test(s)

// Rules whose literals are not chrome: generated Turtle and docs (comments in code), the performance
// report's sentences (prose of the site, AGENTS.md rule 7), commands.
const PROSE_RULES = new Set([
  'ClassDocTurtle-sparql', 'ElementMarkupRoot-sparql', 'ElementMarkupTurtle-sparql', 'SourceBackRendering-sparql',
  'ChangeEntryRendering-sparql',
])
const PROSE_FILES = new Set(['perf/perf.ttl'])
/**
 * Words that are the same in every language: key names as ARIA (aria-keyshortcuts) and key bindings
 * spell them, attribute values (aria-relevant, rel, sandbox), SPARQL's keywords, and the title of a
 * Turtle comment a twin prints (its rule's is skipped as prose, PROSE_RULES).
 */
const SYMBOLS = new Set([
  'Shift+Enter', 'Shift+Tab', 'Alt+ArrowUp', 'Alt+ArrowDown', 'ArrowLeft ArrowRight', 'ArrowUp ArrowDown ArrowLeft ArrowRight',
  'Enter', 'Tab', 'Delete', 'Esc', 'ORDER BY', 'GROUP BY', 'additions text', 'noopener noreferrer',
  'allow-scripts allow-same-origin allow-popups', 'the component',
])

export function ruleLiterals() {
  const found: string[] = []
  for (const f of ONTOLOGY_FILES) {
    if (PROSE_FILES.has(f)) continue
    for (const q of new Parser().parse(readFileSync(join('ontology', f), 'utf8'))) {
      if (q.predicate.value !== SEM + 'construct' && q.predicate.value !== SEM + 'select') continue
      const rule = q.subject.value.replace(/^.*[#/]/, '')
      if (PROSE_RULES.has(rule)) continue
      const query = q.object.value.replace(/^\s*#.*$/gm, '').replace(/\s#[^"\n]*$/gm, '')
      for (const m of query.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
        const s = m[1]!
        if (SYMBOLS.has(s) || code(s)) continue
        if (sentence(s) || /^[A-Z][a-z]+$/.test(s)) found.push(`${f} ${rule}: "${s}"`)
      }
    }
  }
  return found
}

const tsFiles = (d: string): string[] => readdirSync(d).flatMap((f) => {
  const p = join(d, f)
  return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : []
})
/** Where a single word is written out: a name attribute, a text node, a fallback. */
const OUTPUT = /(\?\?|\|\|)\s*$|'(aria-label|aria-roledescription|aria-valuetext|aria-description|title|placeholder|alt)',\s*$|\.text\([^,()]*,\s*$/

export /** RDF/HTML element names, which twins pass around as words. */
const ELEMENTS = new Set(['Div', 'Span', 'Strong', 'Button', 'Small', 'Code', 'Label', 'Section'])
/** Twins of the rules in PROSE_RULES. */
const PROSE_TWINS = new Set(['src/layers/docs.ts'])

export function twinLiterals() {
  const found: string[] = []
  for (const f of [...tsFiles('src/components'), ...tsFiles('src/layers')]) {
    if (PROSE_TWINS.has(f)) continue
    const src = readFileSync(f, 'utf8')
    const lines = src.split('\n')
    for (const l of literals(src)) {
      const line = lines[l.line - 1]!
      if (/Error\(|console\.|^\s*import |^\s*export .* from /.test(line)) continue
      const s = l.text
      if (SYMBOLS.has(s) || code(s)) continue
      const before = src.slice(Math.max(0, l.at - 60), l.at)
      if (sentence(s) || (/^[A-Z][a-z]+$/.test(s) && !ELEMENTS.has(s) && OUTPUT.test(before))) found.push(`${f}:${l.line}: "${s}"`)
    }
  }
  return found
}

