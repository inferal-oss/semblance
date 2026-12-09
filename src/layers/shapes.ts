// The component shapes layer (ontology/layers/shapes.ttl): SHACL node shapes on
// component classes, checked against every component declared in the graph.
import type { NamedNode, Term } from '@rdfjs/types'
import type { FnRule, RuleContext } from '../engine/context.ts'
import { formatLocale } from '../engine/context.ts'
import { sortKey } from '../../rdf-engine/host/intl.ts'
import { TUPLE } from '../render/order-key.ts'
import { H, MOD, NS, RDF_TYPE, RDFS_SUBCLASS, SEM, VAL } from '../ns.ts'
import { labelOf, named, RDFS_LABEL, rdfList, say, str, text } from '../components/util.ts'
import { mint } from '../rdf.ts'
import { md5Key } from '../components/data.ts'

import { NUMERIC as NUMERIC_FAMILIES, numericInput } from '../numeric.ts'

const SH = NS.sh

const XSD = NS.xsd

/** The class and its superclasses, nearest first (memoized: a new subclass link gives the rules a new context). */
function supersOf(ctx: RuleContext, cls: string): Set<string> {
  return ctx.memo('supers ' + cls, () =>
    ctx.untraced(() => {
      const seen = new Set<string>()
      const todo = [cls]
      while (todo.length) {
        const x = todo.shift()!
        if (seen.has(x)) continue
        seen.add(x)
        todo.push(...ctx.objects(ctx.nn(x), RDFS_SUBCLASS).map((t) => t.value))
      }
      return seen
    }),
  )
}

/**
 * Node shapes that target the class or any superclass of it, read each time as the SPARQL rule reads
 * them: shapes are data, and may arrive after this rule first ran (a page's later graphs).
 */
function shapesFor(ctx: RuleContext, cls: string): Term[] {
  return ctx.untraced(() => [...supersOf(ctx, cls)].flatMap((c) => ctx.match(null, SH + 'targetClass', ctx.nn(c)).map((q) => q.subject)))
}

/** Whether `value` is an instance of `cls` (through rdfs:subClassOf). */
function instanceOf(ctx: RuleContext, value: Term, cls: string): boolean {
  return ctx.objects(value, RDF_TYPE).some((t) => supersOf(ctx, t.value).has(cls))
}

const NUMERIC = new Set([XSD + 'integer', XSD + 'decimal', XSD + 'double', XSD + 'float'])
const doubleInput = (value: string) => {
  const input = numericInput(value, XSD + 'double')
  return input.valid ? input.value : NaN
}

const datatypeOf = (t: Term) => (t.termType === 'Literal' ? (t.language ? NS.rdf + 'langString' : t.datatype.value) : undefined)

type Values = Record<string, string | number>

/** A phrase's English label with its placeholders filled (the first of each), as say() fills the viewer's. */
function english(ctx: RuleContext, iri: string, values: Values = {}): string {
  let s = ctx.objects(ctx.nn(iri), RDFS_LABEL).find((t) => t.termType === 'Literal' && t.language.toLowerCase().split('-')[0] === 'en')?.value ?? ''
  for (const [k, v] of Object.entries(values)) s = s.replace(`{${k}}`, () => String(v))
  return s
}

/** A default message: in the viewer's language (`said`), and in English (`fallback`, which keys the result). */
const phrased = (ctx: RuleContext, iri: string, values: Values = {}) => ({ said: say(ctx, iri, values), fallback: english(ctx, iri, values) })
const V = (local: string) => NS.val + local

interface Violation {
  /** The property shape's path; empty for a node shape's own constraint. */
  path: string
  shape: Term
  message: string
  /** The constraint (its sh: local name) and the default message in English, which key the result. */
  kind: string
  fallback: string
  value?: Term
}

/** The violations of one property shape by `focus`. */
function checkProperty(ctx: RuleContext, focus: NamedNode, ps: Term): Violation[] {
  const path = ctx.object(ps, SH + 'path')
  if (!named(path)) return []
  const values = ctx.objects(focus, path.value)
  const out: Violation[] = []
  const short = path.value.replace(/^.*[#/]/, '')
  const fail = (kind: string, phrase: string, values: Values, value?: Term) => {
    const { said, fallback } = phrased(ctx, phrase, values)
    out.push({ path: path.value, shape: ps, value, kind, fallback, message: text(ctx, ps, SH + 'message') ?? `${short}: ${said}` })
  }
  const n = (p: string) => {
    const v = str(ctx.object(ps, SH + p))
    return v === undefined ? undefined : doubleInput(v)
  }
  const min = n('minCount')
  if (min !== undefined && values.length < min) fail('minCount', min === 1 ? NS.c + 'RdfRequiredPhrase' : V('AtLeastValuesPhrase'), { n: min })
  const max = n('maxCount')
  if (max !== undefined && values.length > max) fail('maxCount', V(max === 1 ? 'OneValueOnlyPhrase' : 'AtMostValuesPhrase'), { n: max })
  if (str(ctx.object(ps, SH + 'uniqueLang')) === 'true') {
    const tags = values.map((v) => (v.termType === 'Literal' ? v.language.toLowerCase() : '')).filter((tag) => tag !== '')
    for (const tag of new Set(tags.filter((tag, i) => tags.indexOf(tag) !== i))) fail('uniqueLang', V('OneValuePerLanguagePhrase'), { lang: tag })
  }
  const datatype = str(ctx.object(ps, SH + 'datatype'))
  const cls = str(ctx.object(ps, SH + 'class'))
  const kind = str(ctx.object(ps, SH + 'nodeKind'))
  const allowed = ctx.object(ps, SH + 'in')
  const pattern = str(ctx.object(ps, SH + 'pattern'))
  for (const v of values) {
    if (datatype) {
      const dt = datatypeOf(v)
      const numericValid = dt !== undefined && (!NUMERIC_FAMILIES.has(dt) || numericInput(v.value, dt).valid)
      const ok = numericValid && (dt === datatype || (datatype === XSD + 'string' && dt === XSD + 'string') || (NUMERIC.has(datatype) && dt !== undefined && NUMERIC.has(dt) && (datatype !== XSD + 'integer' || Number.isInteger(doubleInput(v.value)))))
      if (!ok) fail('datatype', V('ExpectedDatatypePhrase'), { datatype: datatype.replace(XSD, 'xsd:') }, v)
    }
    if (cls && !instanceOf(ctx, v, cls)) fail('class', V('ExpectedClassPhrase'), { class: cls.replace(/^.*[#/]/, '') }, v)
    if (kind === SH + 'IRI' && v.termType !== 'NamedNode') fail('nodeKind', V('ExpectedIriPhrase'), {}, v)
    if (kind === SH + 'Literal' && v.termType !== 'Literal') fail('nodeKind', V('ExpectedLiteralPhrase'), {}, v)
    if (allowed && !rdfList(ctx, allowed).some((a) => a.equals(v))) fail('in', V('NotAnAllowedValuePhrase'), {}, v)
    if (v.termType === 'Literal') {
      const x = doubleInput(v.value)
      const lo = n('minInclusive')
      const hi = n('maxInclusive')
      if (lo !== undefined && !(x >= lo)) fail('minInclusive', V('AtLeastValuePhrase'), { n: lo }, v)
      if (hi !== undefined && !(x <= hi)) fail('maxInclusive', V('AtMostValuePhrase'), { n: hi }, v)
      const minLength = n('minLength')
      const maxLength = n('maxLength')
      if (minLength !== undefined || maxLength !== undefined) {
        // SHACL length is SPARQL STRLEN: Unicode code points, not UTF-16
        // units. Count only far enough to decide either bound, without
        // allocating an array for an arbitrarily large graph literal.
        const needed = Math.max(minLength ?? 0, maxLength === undefined ? 0 : maxLength + 1)
        let length = 0
        for (const _ of v.value) {
          if (length >= needed) break
          length++
        }
        if (minLength !== undefined && length < minLength) fail('minLength', V('AtLeastCharactersPhrase'), { n: minLength }, v)
        if (maxLength !== undefined && length > maxLength) fail('maxLength', V('AtMostCharactersPhrase'), { n: maxLength }, v)
      }
      if (pattern !== undefined) {
        let re: RegExp | undefined
        try {
          re = new RegExp(pattern, str(ctx.object(ps, SH + 'flags')) ?? '')
        } catch {}
        if (re && !re.test(v.value)) fail('pattern', V('NoMatchPhrase'), {}, v)
      }
    }
  }
  // Pairs: every value at most every value of another property (e.g. c:value ≤ c:max).
  const other = ctx.object(ps, SH + 'lessThanOrEquals')
  if (named(other)) {
    const bounds = ctx.objects(focus, other.value)
    for (const v of values) for (const b of bounds) if (!(doubleInput(v.value) <= doubleInput(b.value))) fail('lessThanOrEquals', V('MoreThanPhrase'), { property: other.value.replace(/^.*[#/]/, ''), limit: b.value }, v)
  }
  return out
}

/**
 * Whether an alternative of an sh:or holds for `focus`: a property shape read as needing a value
 * along its path (a property, or [ sh:inversePath p ]), of the sh:class of its
 * sh:qualifiedValueShape if it has one (sh:minCount 1, or sh:qualifiedMinCount 1).
 */
function holds(ctx: RuleContext, focus: NamedNode, member: Term): boolean {
  const path = ctx.untraced(() => ctx.object(member, SH + 'path'))
  if (!path) return false
  const inverse = named(path) ? undefined : ctx.untraced(() => ctx.object(path, SH + 'inversePath'))
  const values = named(path) ? ctx.objects(focus, path.value) : named(inverse) ? ctx.match(null, inverse.value, focus).map((q) => q.subject) : []
  const classes = ctx.untraced(() => ctx.objects(member, SH + 'qualifiedValueShape').flatMap((q) => ctx.objects(q, SH + 'class')))
  return classes.length ? values.some((v) => classes.some((c) => instanceOf(ctx, v, c.value))) : values.length > 0
}

/** The violations of the node shape's sh:or lists: the ones none of whose alternatives holds. */
function checkOr(ctx: RuleContext, focus: NamedNode, shape: NamedNode): Violation[] {
  const lists = ctx.untraced(() => ctx.objects(shape, SH + 'or'))
  const failing = lists.filter((list) => !ctx.untraced(() => rdfList(ctx, list)).some((m) => holds(ctx, focus, m)))
  if (!failing.length) return []
  const { said, fallback } = phrased(ctx, V('NoAlternativePhrase'))
  return failing.map(() => ({ path: '', shape, value: focus, kind: 'or', fallback, message: text(ctx, shape, SH + 'message') ?? `${shape.value.replace(/^.*[#/]/, '')}: ${said}` }))
}

const validate: FnRule = (ctx, component, member) => {
  // The component itself, or (member-wise, val:EntryShapes) the entry of it being checked.
  const focus = member ?? component
  if (member && !ctx.match(component, NS.c + 'entry', member).length) return []
  const shapes = ctx.objects(focus, RDF_TYPE).flatMap((t) => shapesFor(ctx, t.value))
  if (!shapes.length) return []
  // sh:sourceShape names the node shape (property shapes are usually blank nodes,
  // which derived graphs never contain).
  const violations = [...new Set(shapes.map((s) => s.value))].flatMap((s) => [
    ...ctx.untraced(() => ctx.objects(ctx.nn(s), SH + 'property')).flatMap((ps) => checkProperty(ctx, focus, ps).map((v) => ({ ...v, shape: ps.termType === 'NamedNode' ? ps : ctx.nn(s) }))),
    ...checkOr(ctx, focus, ctx.nn(s)),
  ])
  if (!violations.length) return []
  const o = ctx.out(component)
  for (const v of violations) {
    // Keyed by what it says (as the SPARQL rule keys it): the same violation keeps its IRI.
    const r = o.node('shape-' + md5Key(`${member ? member.value + ' ' : ''}${v.path} ${v.shape.value} ${v.kind} ${v.fallback} ${v.value?.value ?? ''}`))
    o.t(r, RDF_TYPE, ctx.nn(SH + 'ValidationResult'))
      .t(r, SH + 'focusNode', focus)
      .t(r, SH + 'resultMessage', v.message)
      .t(r, SH + 'sourceShape', v.shape)
      .t(r, SH + 'resultSeverity', ctx.nn(SH + 'Violation'))
      .t(component, VAL.violation, r)
    // A node shape's own constraint (sh:or) is about the focus itself: no path.
    if (v.path) o.t(r, SH + 'resultPath', ctx.nn(v.path))
    if (v.value) o.t(r, SH + 'value', v.value)
  }
  return o.quads
}

/** Outlines a component with violations and explains them in its tooltip. */
const mark: FnRule = (ctx, focus) => {
  // Only results about the component itself (its entries' are shown where it shows them).
  const results = ctx.objects(focus, VAL.violation).filter((r) => ctx.match(r, SH + 'focusNode', focus).length > 0)
  if (!results.length) return []
  const o = ctx.out(focus)
  const root = ctx.nn(mint(focus.value, 'root'))
  const messages = results.map((r) => str(ctx.object(r, SH + 'resultMessage'))).filter((m): m is string => !!m).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  o.attr(root, 'data-sem-shape-invalid', String(messages.length))
  o.t(root, SEM.tooltip, say(ctx, V('ShapeViolationPhrase'), { messages: messages.join(' · ') }))
  return o.quads
}

/** Every recorded result, grouped by component. */
const report: FnRule = (ctx, focus) => {
  const o = ctx.out(focus)
  // By component, then message, in the viewer's collation as an order key (sx:sortKey), as the
  // SPARQL rule places them; a row is keyed by its result.
  ctx.readsLanguage()
  const lang = formatLocale(ctx.languages)
  const results = ctx
    .match(null, RDF_TYPE, SH + 'ValidationResult')
    .map((q) => q.subject)
    .map((r) => ({ r, node: ctx.object(r, SH + 'focusNode'), path: ctx.object(r, SH + 'resultPath'), message: str(ctx.object(r, SH + 'resultMessage')) ?? '' }))
    .filter((x) => named(x.node))
    .map((x) => ({ ...x, key: md5Key(x.r.value), order: TUPLE + 's' + sortKey(x.node!.value, lang) + TUPLE + 's' + sortKey(x.message, lang) }))
  if (ctx.modality === MOD.Text) {
    const root = o.el('root', 'Div')
    for (const x of results) o.t(root, H.hasChild, o.text('l' + x.key, `✕ ${x.node!.value.replace(/^.*[#/]/, '')} — ${x.message}\n`)).t(o.node('l' + x.key), SEM.orderKey, x.order)
    o.renders(root)
    return o.quads
  }
  if (!results.length) {
    o.renders(o.el('root', 'P', { class: 'sem-ok' }, [o.text('ok', text(ctx, focus, NS.c + 'emptyText') ?? say(ctx, NS.c + 'ShapesConformPhrase'))]))
    return o.quads
  }
  const root = o.el('root', 'Ul', { 'aria-label': text(ctx, focus, NS.c + 'label') ?? say(ctx, NS.c + 'ShapeViolationsPhrase') })
  for (const x of results) {
    // Its component's class: the first of its types by IRI.
    const type = ctx.objects(x.node!, RDF_TYPE).filter(named).sort((p, q) => (p.value < q.value ? -1 : p.value > q.value ? 1 : 0))[0]
    const r = 'r' + x.key
    const row = o.el(r, 'Li', {}, [
      o.el(r + '-what', 'Strong', {}, [o.text(r + '-what-text', `${type ? labelOf(ctx, type) : ''} ${x.node!.value.replace(/^.*[#/]/, '')}`)]),
      o.el(r + '-path', 'Code', {}, [o.text(r + '-path-text', x.path ? x.path.value.replace(/^.*[#/]/, 'c:') : '')]),
      o.el(r + '-msg', 'Span', {}, [o.text(r + '-msg-text', x.message)]),
    ])
    o.t(row, SEM.orderKey, x.order).t(root, H.hasChild, row)
  }
  o.renders(root)
  return o.quads
}

export const shapeFunctions: Record<string, FnRule> = { 'shapes:validate': validate, 'shapes:mark': mark, 'shape-report': report }
