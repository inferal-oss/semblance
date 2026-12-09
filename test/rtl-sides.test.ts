import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { NS } from '../src/ns.ts'
import { ONTOLOGY_FILES } from '../src/ontology.ts'

// Every theme, every language (AGENTS.md, rule 7): a side of a box is a logical property
// (inset-inline-start, margin-inline-end, border-inline-start, ...), so a right-to-left page mirrors
// it. A physical side (left, margin-right, border-left, ...) is there on purpose or not at all, and
// says why (sty:physical): a diagram that runs left to right in every language, a box centred on its
// left edge, a glyph drawn with borders, the reset of a physical side set elsewhere.

const PHYSICAL = /^(?:(?:margin|padding|border|scroll-margin|scroll-padding)-(?:left|right)(?:-(?:width|style|color))?|left|right|border-(?:top|bottom)-(?:left|right)-radius)$/

function declarations() {
  const found: { file: string; property: string; physical?: string }[] = []
  for (const file of ONTOLOGY_FILES) {
    const quads = new Parser().parse(readFileSync(join('ontology', file), 'utf8'))
    const bySubject = new Map<string, { property?: string; physical?: string }>()
    for (const q of quads) {
      const e = bySubject.get(q.subject.value) ?? {}
      bySubject.set(q.subject.value, e)
      if (q.predicate.value === NS.sty + 'property') e.property = q.object.value
      if (q.predicate.value === NS.sty + 'physical') e.physical = q.object.value
    }
    for (const e of bySubject.values()) if (e.property) found.push({ file, property: e.property, physical: e.physical })
  }
  return found
}

describe('sides in a right-to-left page', () => {
  const all = declarations()

  it('reads the declarations of the themes', () => {
    expect(all.length).toBeGreaterThan(1000)
    expect(all.some((d) => d.property === 'border-inline-start')).toBe(true)
  })

  it('writes a side as a logical property, unless it says why it is physical', () => {
    expect(all.filter((d) => PHYSICAL.test(d.property) && !d.physical).map((d) => `${d.file}: ${d.property}`)).toEqual([])
  })

  it('says sty:physical only of a physical side', () => {
    expect(all.filter((d) => d.physical && !PHYSICAL.test(d.property)).map((d) => `${d.file}: ${d.property}`)).toEqual([])
  })
})
