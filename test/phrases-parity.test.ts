import { describe, expect, it } from 'vitest'
import type { StoreKind } from '../src/node/load.ts'
import { MOD, NS } from '../src/ns.ts'
import { toHTML } from '../src/render/serialize.ts'
import { setup, SCREEN_LAYERS } from './helpers.ts'

// What components say of their own accord (c:Phrase) is read in the viewer's language by the
// SPARQL rules and their function twins alike (#612): the same HTML, in that language.
const X = 'https://example.org/phrases#'
const graph = `
  @prefix c: <${NS.c}> . @prefix sem: <${NS.sem}> . @prefix x: <${X}> .
  x:q a sem:View ; sem:select "SELECT ?name WHERE { VALUES ?name { } }" .
  x:table a c:Table ; c:query x:q .
  x:kbd a c:Kbd ; c:keys ( "⌥" "↑" ) .
  x:dl a c:DescriptionList .
  x:hex a c:HexView ; c:value "hi" .
  x:json a c:JsonTree ; c:value "{oops" .
  x:a1 a c:Avatar ; c:label "Ada" . x:a2 a c:Avatar ; c:label "Bo" . x:a3 a c:Avatar ; c:label "Cy" .
  x:avatars a c:AvatarGroup ; c:children ( x:a1 x:a2 x:a3 ) ; c:max 1 .
  x:source a c:SourceView .
`
const parts = ['table', 'kbd', 'dl', 'hex', 'json', 'avatars', 'source']
const words: Record<string, string[]> = {
  uk: ['Немає рядків.', 'Таблиця', 'Option + Вгору', 'Нічого описувати.', 'Зсув', 'Шістнадцятковий дамп', 'Байтів: 2', 'Некоректний JSON; показано як текст.', 'ще 2', 'Учасників: 3', 'Немає коду.'],
  ar: ['لا توجد صفوف.', 'جدول', 'الاختيار + أعلى', 'لا شيء للوصف.', 'الإزاحة', 'تفريغ سداسي عشري', 'البايتات: 2', 'ليس JSON صالحًا؛ يُعرض كنص.', '2 أخرى', 'الأعضاء: 3', 'لا يوجد مصدر.'],
}

describe('component phrases in the viewer language, SPARQL and function rules alike', () => {
  for (const kind of ['oxigraph', 'wat'] as StoreKind[])
    for (const [language, expected] of Object.entries(words)) {
      it(`renders the same translated words (${kind}, ${language})`, () => {
        const html = (['sparql', 'function'] as const).map((prefer) => {
          const { screen, runtime } = setup(kind, { modality: MOD.Screen, layers: SCREEN_LAYERS, prefer, languages: [language] }, 1, [graph])
          const text = runtime.project({ modality: MOD.Text, prefer, languages: [language], name: 'text' })
          return parts.map((p) => toHTML(screen.index, X + p) + '\n' + toHTML(text.index, X + p))
        })
        expect(html[0]).toEqual(html[1])
        const all = html[0]!.join('\n')
        for (const w of expected) expect(all, w).toContain(w)
      })
    }
})
