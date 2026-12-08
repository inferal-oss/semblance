import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { NS } from '../src/ns.ts'
import { ONTOLOGY_FILES } from '../src/ontology.ts'
import { ruleLiterals, twinLiterals } from './phrase-scan.ts'

// What a component says of its own accord is a c:Phrase, in every language, on both rule kinds
// (phrase-scan.ts says how the words are found).

describe('what components say is a phrase', () => {
  it('rule templates write no words of their own', () => {
    expect(ruleLiterals()).toEqual([])
  })

  it('function twins write no words of their own', () => {
    expect(twinLiterals()).toEqual([])
  })

  it("a phrase's translations fill the same placeholders", () => {
    const labels = new Map<string, Map<string, string>>()
    const phrases = new Set<string>()
    for (const f of ONTOLOGY_FILES) {
      for (const q of new Parser().parse(readFileSync(join('ontology', f), 'utf8'))) {
        if (q.predicate.value === NS.rdf + 'type' && q.object.value === NS.c + 'Phrase') phrases.add(q.subject.value)
        if (q.predicate.value === NS.rdfs + 'label' && q.object.termType === 'Literal') {
          const m = labels.get(q.subject.value) ?? new Map()
          labels.set(q.subject.value, m.set(q.object.language, q.object.value))
        }
      }
    }
    const holes = (s: string) => [...s.matchAll(/\{(\w*)\}/g)].map((m) => m[1]).sort().join(',')
    const odd = [...phrases].flatMap((p) => {
      const texts = [...(labels.get(p) ?? new Map()).entries()]
      const en = holes(texts.find(([l]) => l === 'en' || l === '')?.[1] ?? '')
      return texts.filter(([, t]) => holes(t) !== en).map(([l, t]) => `${p} @${l}: "${t}" (English fills {${en}})`)
    })
    expect(odd).toEqual([])
  })

  // A framework shape's message is what a reader is told when something does not conform: in every
  // language, on a named shape (l10n:Terms derives texts in the viewer's language for named nodes only,
  // so a translated message on a blank node would be read in English by the SPARQL rules).
  it('framework shapes say what is wrong in every language', () => {
    const found: string[] = []
    for (const f of ONTOLOGY_FILES) {
      const messages = new Map<string, { blank: boolean; langs: Set<string> }>()
      for (const q of new Parser().parse(readFileSync(join('ontology', f), 'utf8'))) {
        if (q.predicate.value !== NS.sh + 'message' || q.object.termType !== 'Literal') continue
        const e = messages.get(q.subject.value) ?? { blank: q.subject.termType === 'BlankNode', langs: new Set() }
        messages.set(q.subject.value, e)
        e.langs.add(q.object.language === 'en' ? '' : q.object.language)
      }
      for (const [s, e] of messages) {
        const absent = ['', 'uk', 'de', 'ar'].filter((l) => !e.langs.has(l))
        if (absent.length) found.push(`${f} ${s}: no ${absent.map((l) => l || 'en').join(', ')}`)
        if (e.blank && e.langs.size > 1) found.push(`${f}: a translated sh:message on a blank node`)
      }
    }
    expect(found).toEqual([])
  })
})
