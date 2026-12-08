import { describe, expect, it } from 'vitest'
import { NS, VAL } from '../src/ns.ts'
import { toHTML } from '../src/render/serialize.ts'
import { setup, SCREEN_LAYERS } from './helpers.ts'

// The validation layer's default messages (val: phrases) are said in the viewer's language, by the
// SPARQL rules and their function twins alike: a field's own check and a form field from a shape (#612).
const X = 'https://example.org/validation-l10n#'
const graph = `
  @prefix c: <${NS.c}> . @prefix val: <${NS.val}> . @prefix sh: <${NS.sh}> . @prefix x: <${X}> .
  x:nameShape a sh:PropertyShape ; sh:minLength 3 .
  x:name a c:TextField ; c:label "Name" ; c:value "ab" ; val:validates x:nameShape .
  x:ps sh:path x:called ; sh:minLength 5 .
  x:ada x:called "Ad" .
  x:form-name a c:ShapeField ; c:propertyShape x:ps ; c:of x:ada .
`
const parts = ['name', 'form-name']
const expected: Record<string, string[]> = {
  en: ['At least 3 characters.', 'At least 5 characters.'],
  uk: ['Символів щонайменше: 3.', 'Символів щонайменше: 5.'],
  ar: ['3 أحرف على الأقل.', '5 أحرف على الأقل.'],
}

describe('default validation messages in the viewer language', () => {
  for (const [language, words] of Object.entries(expected)) {
    it(`says them in ${language}, the same by SPARQL and by function`, () => {
      const html = (['sparql', 'function'] as const).map((prefer) => {
        const { screen } = setup('oxigraph', { layers: [...SCREEN_LAYERS, VAL.Layer], prefer, languages: [language] }, 1, [graph])
        return parts.map((p) => toHTML(screen.index, X + p))
      })
      expect(html[0]).toEqual(html[1])
      html[0]!.forEach((h, i) => expect(h, `${language}: ${words[i]}`).toContain(words[i]!))
    })
  }
})
