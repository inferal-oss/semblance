import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkApp, type CheckFinding } from '../src/check/check.ts'
import { checkSite, pageSources, reportLines } from '../src/check/cli.ts'
import { ontologySources } from '../src/node/load.ts'
import { completeSource } from '../src/sandbox.ts'
import { defineSite } from '../src/server/site.ts'
import { appGraph, galleryFiles } from './harness.ts'

// `semblance check` (#706): what an app says that has no effect, and what it makes by hand.

const ontology = ontologySources()
const EX = '@prefix ex: <https://example.org/app#> .\n'
const check = (turtle: string, sources: Record<string, string> = {}) => checkApp({ ontology, graphs: { 'app.ttl': completeSource(EX + turtle) }, sources })
const of = (findings: CheckFinding[], kind: CheckFinding['kind']) => findings.filter((f) => f.kind === kind)

describe('terms', () => {
  it('reports a term that does not exist, where it is, with the one meant', () => {
    const { findings } = check('ex:a a c:Button ; c:lable "Go" .')
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'unknown-term', severity: 'error', file: 'app.ttl' })
    expect(findings[0]!.message).toContain('c:lable is not a term')
    expect(findings[0]!.message).toContain('c:label')
  })

  it('reads the queries of rules and reactions, not the text a component shows', () => {
    expect(check('ex:r a beh:Reaction ; beh:inserts "CONSTRUCT { ?x c:chekced true } WHERE { ?x a c:Checkbox }" .').findings.map((f) => f.kind)).toEqual(['unknown-term'])
    expect(check('ex:c a c:Code ; c:label "CONSTRUCT { ?x c:chekced true } WHERE { }" .').findings).toEqual([])
  })

  it("leaves the app's own terms alone", () => {
    expect(check('ex:a a ex:Job ; ex:state ex:Running .').findings).toEqual([])
  })

  it('reports Turtle that does not parse', () => {
    expect(check('ex:a a c:Button ; c:label "Go" ex:b .').findings[0]).toMatchObject({ kind: 'syntax', severity: 'error' })
  })
})

describe('what has no effect', () => {
  it('reports a property of other components', () => {
    const { findings } = check('ex:a a c:Button ; c:label "Go" ; c:gridColumns ( ex:b ) .')
    expect(of(findings, 'not-a-property')[0]!.message).toContain('c:gridColumns is a property of c:DataGrid')
  })

  const grid = 'ex:g a c:DataGrid ; c:label "Jobs" ; c:collection ex:jobs ; c:gridColumns ( ex:name ) . ex:name a c:GridColumn ; c:label "Name" ; c:cellProperty rdfs:label . ex:jobs tree:member ex:j1 . ex:j1 rdfs:label "One" ; ex:n 1 .'
  it('reports a grid none of whose members can be a row', () => {
    expect(of(check(grid).findings, 'no-rows')[0]!.message).toContain('ldes:sequencePath')
    expect(of(check(grid + ' ex:jobs ldes:sequencePath ex:m .').findings, 'no-rows')[0]!.message).toContain('no member of ex:jobs has ex:m')
    expect(check(grid + ' ex:jobs ldes:sequencePath ex:n .').findings).toEqual([])
  })
})

describe('what a component already does', () => {
  it('reports a restyled component, and what to say instead', () => {
    const { findings } = check('[] a sty:StyleRule ; sty:appliesTo c:Badge ; sty:declares [ sty:property "padding" ; sty:raw "4px" ] , [ sty:property "color" ; sty:raw "red" ] .')
    expect(of(findings, 'restyle')).toHaveLength(1)
    expect(findings[0]!.message).toMatch(/c:Badge.*pos:inset.*sty:tone/)
  })

  it("leaves a theme's rules and an own class's alone", () => {
    expect(check('ex:Brand a sty:Theme . [] a sty:StyleRule ; sty:appliesTo c:Badge ; sty:when ex:Brand ; sty:declares [ sty:property "color" ; sty:raw "red" ] .').findings).toEqual([])
    expect(check('ex:Gauge rdfs:subClassOf sem:Component . [] a sty:StyleRule ; sty:appliesTo ex:Gauge ; sty:declares [ sty:property "color" ; sty:raw "red" ] .').findings).toEqual([])
  })

  it('reports a chart whose view is not maintained', () => {
    const chart = 'ex:c a c:LineChart ; c:label "CPU" ; c:view ex:v . ex:v sem:select "SELECT ?category ?value WHERE { ?s ex:at ?category ; ex:cpu ?value }" ; a sem:View'
    expect(of(check(chart + ' .').findings, 'view')[0]).toMatchObject({ severity: 'error', message: expect.stringContaining('iv:materialize iv:Graph') })
    expect(of(check(chart + ' , iv:View ; iv:materialize iv:Graph .').findings, 'view')).toEqual([])
  })

  it('reports a frame in a frame', () => {
    const stat = ' ex:s a c:Stat ; c:label "Late" ; c:value 6 .'
    expect(of(check('ex:k a c:Card ; c:content ex:s .' + stat).findings, 'frame')[0]!.message).toContain('ex:k is a card around')
    expect(of(check('ex:g a c:Grid ; c:children ( ex:s ) .' + stat).findings, 'frame')).toEqual([])
  })

  it('reports rows of texts', () => {
    const row = (n: number) => `ex:r${n} a c:Stack ; c:children ( ex:a${n} ex:b${n} ex:c${n} ) . ${['a', 'b', 'c'].map((x) => `ex:${x}${n} a c:Text ; c:label "x" .`).join(' ')}`
    expect(of(check(`ex:t a c:Stack ; c:children ( ex:r1 ex:r2 ex:r3 ) . ${[1, 2, 3].map(row).join(' ')}`).findings, 'rows')[0]!.message).toContain('c:DataGrid')
  })

  it('reports an interface built in host code inside an island', () => {
    const { findings } = check('ex:page a ext:Island ; ext:adapter ext:Widget ; ext:widget "app" ; c:label "App" .', {
      'app.ts': 'el.innerHTML = `<table ><tr><td>1</td></tr></table>`; document.createElement("dialog")',
      'app.css': '.a { color: red } .b { padding: 1px } .c { display: flex } [data-sem-c=button] { color: blue }',
    })
    expect(of(findings, 'island')).toMatchObject([{ severity: 'error', message: expect.stringContaining('not built with Semblance') }])
    expect(of(check('ex:page a ext:Island ; c:label "Editor" .', { 'app.ts': 'openEditor(el)' }).findings, 'island')).toMatchObject([{ severity: 'warning' }])
    expect(of(findings, 'by-hand')[0]!.message).toMatch(/<table>.*<dialog>|<dialog>.*<table>/)
    expect(of(findings, 'css')[0]!.message).toContain('1 of them reaching')
  })

  it('leaves an island among components alone', () => {
    const { findings } = check('ex:page a c:Stack ; c:children ( ex:map ex:t ex:g ex:s ) . ex:map a ext:Island ; c:label "Map" . ex:t a c:Table . ex:g a c:Stat . ex:s a c:SearchField .')
    expect(of(findings, 'island')).toEqual([])
  })
})

describe("Semblance's own site", () => {
  it('says nothing that has no effect', () => {
    const { findings } = checkApp({ ontology, graphs: { 'demo/app.ttl': appGraph, ...galleryFiles } })
    expect(findings.filter((f) => f.severity === 'error' || f.kind === 'not-a-property')).toEqual([])
  })
})

describe('the command', () => {
  it("names the files, reads what the page loads, and adds the shapes' results", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'semblance-check-'))
    try {
      const app = completeSource(EX + 'ex:page a c:Stack ; c:children ( ex:f ) .\nex:f a c:TextField .\n')
      writeFileSync(join(dir, 'app.ttl'), app)
      writeFileSync(join(dir, 'index.html'), '<script type="module" src="/main.ts"></script>')
      writeFileSync(join(dir, 'main.ts'), "import './app.css'\nimport { x } from './lib.js'\nimport t from './app.ttl?raw'\n")
      writeFileSync(join(dir, 'lib.ts'), 'export const x = 1')
      writeFileSync(join(dir, 'unused.ts'), '')
      writeFileSync(join(dir, 'app.css'), '')
      expect(Object.keys(pageSources(dir)).sort()).toEqual(['app.css', 'index.html', 'lib.ts', 'main.ts'])
      const report = await checkSite(join(dir, 'semblance.config.ts'), defineSite({ root: 'https://example.org/app#page', graphs: () => [app] }))
      expect(of(report.findings, 'shape')[0]).toMatchObject({ severity: 'error', file: 'app.ttl' })
      expect(reportLines(report)[0]).toMatch(/^ {2}error {2}app\.ttl:\d+: ex:f: /)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})
