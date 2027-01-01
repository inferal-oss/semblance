import { readFileSync } from 'node:fs'
import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import { generateGuide, guideTerms } from '../scripts/gen-guide.ts'
import { checkApp } from '../src/check/check.ts'
import { loadStore, ontologySources } from '../src/node/load.ts'
import { NS } from '../src/ns.ts'
import { completeSource } from '../src/sandbox.ts'
import { renderToString } from '../src/server/render.ts'
import { galleryFiles } from './harness.ts'

// The guide the package carries for whoever builds with it, agents first (#706): docs/USING.md and
// what scripts/gen-guide.ts makes of the ontology and the gallery. An agent copies what it finds here,
// so every example loads and renders, and every term exists.

const using = readFileSync(new URL('../docs/USING.md', import.meta.url), 'utf8')
const { components, files } = generateGuide()
const ontology = ontologySources()
const DRAWS_NOTHING = new Set(['TextFilter', 'ValueFilter', 'FlagFilter', 'Threshold'])

async function render(turtle: string, root: string) {
  const store = loadStore('wat', turtle)
  const r = await renderToString({ store, root, styles: false })
  const f = store.factory
  const violations = store.match(null, f.namedNode(NS.sh + 'resultMessage'), null).map((q) => `${store.match(q.subject, f.namedNode(NS.sh + 'focusNode'), null)[0]?.object.value}: ${q.object.value}`)
  const { html, errors } = r
  r.runtime.dispose()
  return { html, errors, violations }
}

/** Components a specimen demonstrates that the guide leaves out, each because an app does not write it, or rarely does. */
const ELSEWHERE = [
  // Made by the component that has them.
  'FileItem', 'DiffLine', 'TimeAxis',
  // The site's own tools for showing Semblance: cards with their source, inspectors of the page.
  'Flippable', 'QueryView', 'StreamStats', 'ElementMarkup', 'Highlight',
]

describe('the guide', () => {
  it('names every component the gallery demonstrates, or says why not', () => {
    const named = new Set(guideTerms())
    const quads = ontology.flatMap((t) => new Parser().parse(t))
    const rendered = new Set(quads.filter((q) => q.predicate.value === NS.sem + 'targets').map((q) => q.object.value))
    const inner = new Set(quads.filter((q) => q.predicate.value === NS.rdfs + 'comment' && /^\s*(Internal|Derived|Minted|Mixin)/.test(q.object.value)).map((q) => q.subject.value))
    const demonstrated = Object.values(galleryFiles).flatMap((t) => new Parser().parse(t)).filter((q) => q.predicate.value === NS.c + 'demonstrates').map((q) => q.object.value)
    const shown = [...new Set(demonstrated)].filter((c) => c.startsWith(NS.c) && rendered.has(c) && !inner.has(c)).map((c) => c.slice(NS.c.length))
    expect(shown.filter((c) => !named.has(c) && !ELSEWHERE.includes(c)).sort()).toEqual([])
    expect(ELSEWHERE.filter((c) => named.has(c) || !shown.includes(c))).toEqual([])
  })

  it('has an example for every component it names', () => {
    expect(components.filter((c) => !c.example).map((c) => c.name)).toEqual([])
  })

  it.each(components.filter((c) => c.example && !c.cut).map((c) => [c.name, c] as const))('c:%s: its example loads and renders', async (_, c) => {
    const { html, errors } = await render(c.example, c.focus)
    expect(errors).toEqual([])
    // A filter or a limit draws nothing of its own: it shapes what reads it.
    if (!DRAWS_NOTHING.has(c.name)) expect(html.length).toBeGreaterThan(0)
    expect(checkApp({ ontology, graphs: { example: c.example } }).findings.filter((f) => f.severity === 'error')).toEqual([])
  })

  it('links only to its own files', () => {
    for (const [path, text] of files)
      if (path.endsWith('.md'))
        for (const [, to] of text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)) expect(files.has(new URL(to!, 'file:///' + path).pathname.slice(1)), `${path}: ${to}`).toBe(true)
  })

  it('lists every whole app it carries, each linked to its file', () => {
    const listed = [...using.slice(using.indexOf('## Whole apps')).matchAll(/`([\w-]+\.ttl)`/g)].map((m) => 'examples/' + m[1])
    expect(listed.length).toBeGreaterThan(8)
    expect([...listed].sort()).toEqual([...files.keys()].filter((f) => f.startsWith('examples/')).sort())
    for (const f of listed) expect(files.get('README.md'), f).toContain(`](${f})`)
  })
})

const blocks = (text: string) => [...text.matchAll(/```turtle\n([\s\S]*?)```/g)].map((m) => m[1]!)
const wiring = using.indexOf('## How they are wired')

describe('the page to start from', () => {
  const page = completeSource(blocks(using.slice(0, wiring)).join('\n'))

  it('is complete, and nothing in it is objected to', async () => {
    expect(checkApp({ ontology, graphs: { page } }).findings).toEqual([])
    const { html, errors, violations } = await render(page, 'https://example.org/app#page')
    expect(errors).toEqual([])
    expect(violations).toEqual([])
    for (const text of ['Depot', 'Drivers', '128', 'A piano', 'Harbour Street 4']) expect(html).toContain(text)
    expect(html).not.toContain('No drivers yet')
  })
})

describe('its recipes', () => {
  const recipes = blocks(using.slice(wiring)).join('\n')
  // What the recipes leave to the reader.
  const around = `@prefix ex: <https://example.org/app#> .
ex:prefixes sh:declare [ sh:prefix "ex" ; sh:namespace "https://example.org/app#"^^xsd:anyURI ] .
ex:app ex:area ex:Jobs . ex:area rdfs:range ex:Area .
ex:Jobs a ex:Area ; rdfs:label "Jobs" . ex:Settings a ex:Area ; rdfs:label "Settings" .
ex:jobs-page a c:Text ; c:label "the jobs" . ex:settings-page a c:Text ; c:label "the settings" .
ex:job1 rdfs:label "Nightly build" ; ex:state ex:Running . ex:job2 rdfs:label "Deploy" ; ex:state ex:Stopped .
ex:Stopped a ex:State ; rdfs:label "Stopped" ; sem:order 3 .
ex:d1 a ex:Day ; ex:date "2026-03-01" ; ex:count 4 . ex:d2 a ex:Day ; ex:date "2026-03-02" ; ex:count 9 .
ex:SeatMap rdfs:subClassOf sem:Component . ex:SeatMapRendering a sem:Rendering ; sem:targets ex:SeatMap .
ex:SeatMapRule a sem:Rule ; sem:implements ex:SeatMapRendering ; sem:construct "CONSTRUCT { ?r a rdfhtml:P } WHERE { $this a ex:SeatMap }" .
ex:link1 rdfs:label "Deck" ; ex:url "https://example.org/l/1" .
ex:page a c:Stack ; pos:direction pos:Column ; c:children ( ex:by-state ex:areas ex:search ex:grid ex:visits ex:stop ex:confirm ex:copy ex:what-happened ex:email ex:next ex:summary ex:toasts ) .
`
  const app = completeSource(around + recipes)

  it('say nothing the check objects to', () => {
    expect(checkApp({ ontology, graphs: { recipes: app } }).findings).toEqual([])
  })

  it('render what the guide says they do', async () => {
    const { html, errors, violations } = await render(app, 'https://example.org/app#page')
    expect(errors).toEqual([])
    expect(violations).toEqual([])
    for (const text of ['Running', 'the jobs', 'Nightly build', 'Find a job', 'Stop the job', 'Renewed', 'Copy the link', 'Continue']) expect(html).toContain(text)
    expect(html).not.toContain('the settings')
    // A chart that cannot draw says so in its place.
    expect(html).not.toMatch(/is not a maintained view|No view\./)
    expect(html).toContain('2026-03-02: 9')
    expect(html.indexOf('Renewed')).toBeLessThan(html.indexOf('Opened'))
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*(<[^>]*>)*Continue/)
  })
})
