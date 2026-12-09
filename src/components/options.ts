// Option presentations (c:OptionControl, ontology/components/controls.ttl): how one control
// presents one of its options. The function twin of c:OptionPresentations-sparql resolves the
// authored c:presents for the viewer under the control (<focus>/~present-<option>); the choosers'
// function twins read those nodes as their SPARQL rules do (presentation()), and the reactions
// refuse a disabled option from the authored statement itself (refuses()).
import type { NamedNode, Quad, Term } from '@rdfjs/types'
import type { FnRule, RuleContext } from '../engine/context.ts'
import { C, NS, XSD_BOOLEAN } from '../ns.ts'
import { encodeForUri, isTrue, named, picked } from './util.ts'
import { phrase } from './feedback.ts'

const SYMBOL = NS.sem + 'symbol'
const UNAVAILABLE = NS.c + 'UnavailablePhrase'

/** Where a control's presentation of an option is resolved (as the SPARQL rule mints it). */
export const presentationNode = (ctx: RuleContext, control: Term, option: Term): NamedNode =>
  ctx.nn(`${control.value}/~present-${encodeForUri(option.value)}`)

const least = (ts: Term[]) => ts.reduce<string | undefined>((a, t) => (a === undefined || t.value < a ? t.value : a), undefined)

/**
 * A presentation's text, as the SPARQL rule picks it: the viewer's language when a named
 * presentation has several (l10n:Terms' twin), else the untagged text, then English, then any;
 * the least of several at one step.
 */
function pick(ctx: RuleContext, p: Term, property: string): string | undefined {
  const values = ctx.objects(p, property).filter((t) => t.termType === 'Literal')
  if (!values.length) return undefined
  const translated = named(p) ? picked(ctx, p, property) : undefined
  if (translated !== undefined) return translated
  const lang = (t: Term) => (t.termType === 'Literal' ? t.language.toLowerCase() : '')
  return least(values.filter((t) => lang(t) === '')) ?? least(values.filter((t) => lang(t) === 'en' || lang(t).startsWith('en-'))) ?? least(values)
}

const min = (a: string | undefined, b: string | undefined) => (a === undefined ? b : b === undefined ? a : b < a ? b : a)

/** c:OptionPresentations-fn: the twin of c:OptionPresentations-sparql. */
const presentations: FnRule = (ctx, focus) => {
  type Merged = { off: boolean; why?: string; label?: string; help?: string; tip?: string; symbol?: string }
  const byOption = new Map<string, { option: NamedNode; m: Merged }>()
  for (const p of ctx.objects(focus, C.presents)) {
    for (const option of ctx.objects(p, C.option)) {
      if (!named(option)) continue
      const entry = byOption.get(option.value) ?? { option, m: { off: false } }
      byOption.set(option.value, entry)
      const m = entry.m
      m.off ||= ctx.objects(p, C.disabled).some(isTrue)
      m.why = min(m.why, pick(ctx, p, C.reason))
      m.label = min(m.label, pick(ctx, p, C.label))
      m.help = min(m.help, pick(ctx, p, C.help))
      m.tip = min(m.tip, pick(ctx, p, C.tooltip))
      m.symbol = min(m.symbol, least(ctx.objects(p, SYMBOL).filter((t) => t.value !== '')))
    }
  }
  if (!byOption.size) return []
  const o = ctx.out(focus)
  const unavailable = phrase(ctx, UNAVAILABLE, 'Unavailable')
  for (const { option, m } of byOption.values()) {
    const node = o.node('present-' + encodeForUri(option.value))
    o.t(node, C.option, option)
    if (m.off) {
      o.t(node, C.disabled, ctx.f.literal('true', ctx.nn(XSD_BOOLEAN)))
      o.t(node, C.reason, m.why ?? unavailable)
      o.t(node, C.note, m.why === undefined ? unavailable : `${unavailable}: ${m.why}`)
    }
    if (m.label !== undefined) o.t(node, C.label, m.label)
    if (m.help !== undefined) o.t(node, C.help, m.help)
    if (m.tip !== undefined) o.t(node, C.tooltip, m.tip)
    if (m.symbol !== undefined) o.t(node, SYMBOL, m.symbol)
  }
  return o.quads
}

/** How a control presents an option, as c:OptionPresentations resolved it (nothing said: all undefined). */
export interface Presentation {
  disabled: boolean
  /** Why it is disabled (the reason, else the phrase). */
  reason?: string
  /** What text says of a disabled option: "Unavailable: <reason>". */
  note?: string
  label?: string
  help?: string
  tooltip?: string
  symbol?: string
}

export function presentation(ctx: RuleContext, control: Term, option: Term): Presentation {
  const n = presentationNode(ctx, control, option)
  const s = (p: string) => ctx.object(n, p)?.value
  return {
    disabled: isTrue(ctx.object(n, C.disabled)),
    reason: s(C.reason),
    note: s(C.note),
    label: s(C.label),
    help: s(C.help),
    tooltip: s(C.tooltip),
    symbol: s(SYMBOL),
  }
}

/** What hovering or focusing a button option shows: why it is disabled, else its tooltip, else its help. */
export const hoverText = (p: Presentation) => (p.disabled ? p.reason : undefined) ?? p.tooltip ?? p.help

/** Whether a control refuses an option: a presentation of it by the control says c:disabled true (as c:Select, c:Pick and c:ChipsToggle read it). */
export function refuses(ctx: { match(s: Term | null, p: string | null, o: Term | null): Quad[] }, control: Term, option: Term): boolean {
  return ctx
    .match(control, C.presents, null)
    .some(({ object: p }) => ctx.match(p, C.option, option).length > 0 && ctx.match(p, C.disabled, null).some((q) => isTrue(q.object)))
}

export const optionsFunctions: Record<string, FnRule> = {
  'options:presentations': presentations,
}
