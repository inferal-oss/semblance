import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkApp, type CheckFinding } from '../src/check/check.ts'
import { afterBuild, checkSite, exceptionLines, pageSources, reportLines } from '../src/check/cli.ts'
import { KINDS } from '../src/check/check.ts'
import { writeGuide } from '../scripts/gen-guide.ts'
import { ontologySources } from '../src/node/load.ts'
import { completeSource } from '../src/sandbox.ts'
import { defineSite } from '../src/server/site.ts'
import { appGraph, galleryFiles } from './harness.ts'

// `semblance check` (#706): what an app says that has no effect, and what it makes by hand.

const ontology = ontologySources()
const EX = '@prefix ex: <https://example.org/app#> .\n'
const check = (turtle: string, sources: Record<string, string> = {}) => checkApp({ ontology, graphs: { 'app.ttl': completeSource(EX + turtle) }, sources, root: 'https://example.org/app#page' })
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

  it('reports a term that went, with its name now', () => {
    const { findings } = check('ex:t a c:DataGrid ; c:label "Jobs" ; c:sortBy ex:p .')
    expect(findings).toMatchObject([{ kind: 'retired', severity: 'error', message: expect.stringContaining('c:sortBy is no longer a term') }])
    // Nor is one suggested for a misspelling.
    expect(check('ex:t a c:DataGrid ; c:label "Jobs" ; c:sortByy ex:p .').findings[0]!.message).not.toContain('c:sortBy?')
    // A change that retires it names it.
    expect(check('ex:x a chg:Change ; chg:retires c:sortBy ; chg:migrations ( ex:m ) . ex:m mig:forward "DELETE { ?g c:sortBy ?c } WHERE { ?g c:sortBy ?c }" .').findings).toEqual([])
  })

  it("reads a query's own PREFIX before the framework's", () => {
    expect(check('ex:r a beh:Reaction ; beh:inserts "PREFIX net: <https://my.org/net#> CONSTRUCT { ?x net:router true } WHERE { ?x a net:Host }" .').findings).toEqual([])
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
    // The order is a number, as the grid reads it: not a text or a date.
    expect(of(check(grid.replace('ex:n 1', 'ex:n "1"') + ' ex:jobs ldes:sequencePath ex:n .').findings, 'no-rows')[0]!.message).toContain('is not a number ("1")')
  })
})

describe('what a component already does', () => {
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
    // An editor's adapter that makes a button is an app around something that exists; an island at the root is the page.
    const editor = 'ex:page a c:Stack ; c:children ( ex:h ex:e ) . ex:h a c:Heading ; c:label "Notes" . ex:e a ext:Island ; ext:adapter ext:Widget ; ext:widget "editor" ; c:label "Editor" .'
    const adapter = { 'editor.ts': "host.append(document.createElement('button'))" }
    expect(of(check(editor, adapter).findings, 'island')).toMatchObject([{ severity: 'warning' }])
    expect(of(check('ex:page a ext:Island ; c:label "App" .', adapter).findings, 'island')).toMatchObject([{ severity: 'error' }])
    expect(of(findings, 'by-hand')[0]!.message).toMatch(/<table>.*<dialog>|<dialog>.*<table>/)
    expect(of(findings, 'css')[0]).toMatchObject({ severity: 'error', message: expect.stringContaining('4 rules of CSS') })
  })

  it('leaves an island among components alone', () => {
    const { findings } = check('ex:page a c:Stack ; c:children ( ex:map ex:t ex:g ex:s ) . ex:map a ext:Island ; c:label "Map" . ex:t a c:Table . ex:g a c:Stat . ex:s a c:SearchField .')
    expect(of(findings, 'island')).toEqual([])
  })
})

describe("HTML of the app's own", () => {
  const P = '@prefix um: <https://semblance.dev/ns/unmanaged#> . '
  const tile = 'ex:page a c:Stack ; c:children ( ex:t ) . ex:t a ex:Tile . ex:Tile rdfs:subClassOf sem:Component . ex:r a sem:Rendering ; sem:targets ex:Tile . '
  const rule = (q: string) => `${tile}ex:r-s a sem:Rule ; sem:implements ex:r ; sem:construct \"\"\"${q}\"\"\" . `
  const slot = 'ex:page a c:Stack ; c:children ( ex:h ) . ex:h a c:HostSlot .'
  const errors = (turtle: string, sources?: Record<string, string>) => of(check(P + turtle, sources).findings, 'by-hand').filter((f) => f.severity === 'error')

  it.each([
    ['boxes and text', 'CONSTRUCT { ?r a rdfhtml:Div . ?h a rdfhtml:H2 . ?u a rdfhtml:Ul } WHERE { $this a ex:Tile }', '<h2>'],
    ['another prefix', 'PREFIX h: <https://ia2.dev/spec/rdf-html#> CONSTRUCT { ?r a h:Table } WHERE { $this a ex:Tile }', '<table>'],
    ['a whole IRI', 'CONSTRUCT { ?r a <https://ia2.dev/spec/rdf-html#Table> } WHERE { $this a ex:Tile }', '<table>'],
    ['a type from VALUES', 'CONSTRUCT { ?r a ?t } WHERE { $this a ex:Tile VALUES ?t { rdfhtml:Table } }', '<table>'],
    ['one box with text', 'CONSTRUCT { ?r a rdfhtml:Div ; rdfhtml:hasChild ?x . ?x a rdfhtml:Text ; rdfhtml:data "hi" } WHERE { $this a ex:Tile }', '<div>'],
    ['a drawing', 'PREFIX svg: <https://semblance.dev/ns/svg#> CONSTRUCT { ?r a svg:Svg } WHERE { $this a ex:Tile }', '<svg>'],
  ])('finds it in a rule: %s', (_, query, tag) => {
    expect(errors(rule(query))).toMatchObject([{ message: expect.stringContaining(tag), file: 'app.ttl' }])
  })

  it.each([
    ['innerHTML', 'slot.innerHTML = `<div class="card"><h2>${n}</h2></div>`'],
    ['innerHTML, added to', 'slot.innerHTML += row'],
    ['insertAdjacentHTML', 'slot.insertAdjacentHTML("beforeend", row)'],
    ['setHTMLUnsafe', 'slot.setHTMLUnsafe("<table></table>")'],
    ['DOMParser', 'new DOMParser().parseFromString("<p>x</p>", "text/html")'],
    ['createElement', 'slot.append(document.createElement("div"))'],
    ['createElementNS', "document.createElementNS('http://www.w3.org/2000/svg', 'svg')"],
    ['a helper', 'const el = (tag) => document.createElement(tag)'],
    ['a template', 'render(html`<p>${x}</p>`, slot)'],
  ])('finds it in host code: %s', (_, code) => {
    expect(errors(slot, { 'main.ts': `import x from 'y'\n${code}` })).toMatchObject([{ file: 'main.ts', line: 2 }])
  })

  it('finds it in JSX, the page, the data, and a function that renders', () => {
    expect(errors(slot, { 'app.tsx': 'export const A = () => <section><ul/></section>' })[0]!.message).toContain('<section>, <ul>')
    expect(errors(slot, { 'index.html': '<body><header><h1>App</h1></header><div id="app"></div></body>' })[0]!.message).toContain('<header>, <h1>')
    expect(errors('ex:page a c:Stack ; c:children ( ex:d ) . ex:d a rdfhtml:Table .')[0]!.message).toContain('elements as data')
    expect(errors(tile + 'ex:r-f a sem:Rule ; sem:implements ex:r ; sem:function "tile" .')[0]!.message).toContain('the function "tile"')
    expect(of(check('ex:t a c:Text ; c:label "<b>Late</b>, see" .').findings, 'by-hand')).toMatchObject([{ severity: 'warning' }])
  })

  it('leaves alone what makes none', () => {
    const code = `// el.innerHTML = '<div>'
/* document.createElement('div') */
slot.innerHTML = ''
if (slot.innerHTML === was) fetch('https://a.b/c')
document.createElement('script'); const a = document.createElement('a'); a.download = 'x.csv'
createElement(App); const xs: Array<string> = []`
    expect(errors(slot, { 'main.ts': code, 'types.tsx': 'const m = new Map<string, number>(); const f = <App/>' })).toEqual([])
    expect(errors(slot, { 'index.html': '<!doctype html><html><head><title>x</title><style>body{margin:0}</style></head><body><!-- <p> --><main><div id="app"></div></main><script type="module" src="/main.ts"></script></body></html>' })).toEqual([])
    // One box around components; a rule that derives what a component says; prose about a tag.
    expect(errors(rule('CONSTRUCT { ?r a rdfhtml:Div ; rdfhtml:hasChild ?c } WHERE { $this c:content ?c }'))).toEqual([])
    expect(errors(rule('CONSTRUCT { $this c:label ?l } WHERE { $this ex:n ?l }'))).toEqual([])
    expect(errors(rule('CONSTRUCT { $this c:label ?l } WHERE { ?x a rdfhtml:Table ; c:label ?l }'))).toEqual([])
    expect(errors(tile + 'ex:r sem:inputOnly true . ex:r-f a sem:Rule ; sem:implements ex:r ; sem:function "derive" .')).toEqual([])
    expect(check('ex:t a c:Text ; c:label "A <nav> landmark" .').findings).toEqual([])
  })

  const table = rule('CONSTRUCT { ?r a rdfhtml:Table } WHERE { $this a ex:Tile }')
  it('allows what an exception gives a reason for, and lists it', () => {
    const report = check(P + table + '[] a um:Exception ; um:component ex:Tile ; um:because "Seats at their places" .')
    expect(report.findings).toEqual([])
    expect(report.exceptions).toEqual([{ allows: 'ex:Tile', because: 'Seats at their places' }])
    expect(exceptionLines(report)[0]).toContain("allowed ex:Tile: HTML or a look of its own, because Seats")
  })

  it("allows host code's only in an island's adapter", () => {
    const island = 'ex:page a c:Stack ; c:children ( ex:m ) . ex:m a ext:Island ; ext:adapter ext:Widget ; ext:widget "map" ; c:label "Map" .'
    const widget = "import { leaflet } from 'leaflet'\nimport { legend } from './legend.ts'\nexport const map = { mount(el) { el.innerHTML = '<p>'; return { update() {}, destroy() {} } } }"
    const sources = { 'main.ts': "import { map } from './map.ts'\nimport './rest.ts'\nmount(el, { widgets: { map } })", 'map.ts': widget, 'legend.ts': "el.innerHTML = '<ul>'", 'rest.ts': "el.innerHTML = '<table>'" }
    expect(errors(island, sources).map((f) => f.file)).toEqual(['rest.ts'])
    // The same file without an island that names a widget is not an adapter.
    expect(errors(slot, sources).map((f) => f.file).sort()).toEqual(['legend.ts', 'map.ts', 'rest.ts'])
    const tag = 'ex:page a c:Stack ; c:children ( ex:r ) . ex:r a ext:Island ; ext:adapter ext:CustomElement ; ext:tag "star-rating" ; c:label "Rating" .'
    const element = (name: string) => ({ 'r.ts': `class R extends HTMLElement { connectedCallback() { this.innerHTML = '<b>' } } customElements.define('${name}', R)` })
    expect(errors(tag, element('star-rating'))).toEqual([])
    expect(errors(tag, element('whole-page'))).toHaveLength(1)
  })

  it('reports an exception with no reason, and one that allows nothing', () => {
    const none = check(P + table + '[] a um:Exception ; um:component ex:Tile ; um:because " " .').findings
    expect(none.map((f) => f.kind).sort()).toEqual(['by-hand', 'exception'])
    expect(of(check(P + tile + '[] a um:Exception ; um:component ex:Tile ; um:because "x" .').findings, 'exception')[0]!.message).toContain('allows nothing')
    // The browser guard's are not this check's.
    expect(check(P + 'ex:x a um:Exception ; um:selector ".a" ; um:because "x" .').findings).toEqual([])
  })
})

describe('styles over the components', () => {
  const P = '@prefix um: <https://semblance.dev/ns/unmanaged#> . '
  const styles = (turtle: string, sources?: Record<string, string>) => check(P + turtle, sources).findings.filter((f) => f.kind === 'css' || f.kind === 'restyle')
  const rule = (on: string, css = 'padding', more = '') => `[] a sty:StyleRule ; ${on} ; ${more} sty:declares [ sty:property "${css}" ; sty:raw "1px" ] . `
  const hero = 'ex:Hero rdfs:subClassOf c:Stack ; sem:slug "ex-hero" . '
  const page = (css: string) => ({ 'index.html': '<body><div id="app"></div></body>', 'app.css': css })

  it.each([
    ['a component', rule('sty:appliesTo c:Button'), 'restyles c:Button (padding)'],
    ['a subclass of one', hero + rule('sty:appliesTo ex:Hero', 'color'), 'sty:tone, sty:emphasis'],
    ['the inside of one', hero + rule('sty:appliesTo ex:Hero', 'flex', 'sty:part "> button[type]" ;'), 'the inside of ex:Hero'],
    ['a layout of its own', rule('sty:when ex:Wide', 'display'), 'restyles ex:Wide'],
    ['any element of the framework', rule('sty:part "[data-sem-c=card]"'), 'the inside of the page'],
    ['a theme as a stylesheet', 'ex:Brand a sty:Theme ; sty:declares [ sty:property "--sem-accent" ; sty:raw "red" ] , [ sty:property "padding-left" ; sty:raw "37px" ] .', 'ex:Brand is a theme that says padding-left'],
  ])('refuses a style rule for %s', (_, turtle, says) => {
    expect(styles(turtle)).toMatchObject([{ kind: 'restyle', severity: 'error', line: expect.any(Number), message: expect.stringContaining(says) }])
  })

  it.each([
    ['a class', '.hero { padding: 1px }'],
    ['a hook attribute of its own', '[data-status=Hero] { background: url(a.svg) }'],
    ['an element inside the page', 'body button { color: red }'],
    ['a rule nested in the body', 'body { margin: 0; .x { color: red } }'],
    ['a rule for a phone', '@media (max-width: 400px) { #app > div { gap: 0 } }'],
    ['a token of the theme', ':root { --sem-accent: red }'],
    ['everything', '* { margin: 0 }'],
  ])('refuses CSS for %s', (_, css) => {
    expect(styles('ex:page a c:Stack .', page(css))).toMatchObject([{ kind: 'css', severity: 'error', file: 'app.css' }])
  })

  it.each([
    ['el.style.padding = "3px"'],
    ['el.style.setProperty("gap", x)'],
    ['el.setAttribute("style", css)'],
    ['document.adoptedStyleSheets = [sheet]'],
    ['document.head.append(Object.assign(document.createElement("style"), { textContent: css }))'],
    ['const head = `<style>.a { color: red }</style>`'],
  ])('refuses styles in host code: %s', (code) => {
    expect(styles('ex:page a c:Stack .', { 'main.ts': code })).toMatchObject([{ kind: 'css', severity: 'error', line: 1 }])
  })

  it("leaves the page's frame, a brand, and what the app renders itself alone", () => {
    const frame = `@charset "utf-8"; @import "x.css"; @font-face { font-family: A; src: url(data:font/woff2;base64,a;b{c}) }
      html, body { margin: 0; background: #fff } body:not(.x) { min-height: 100vh } #app { min-height: 100% } *, *::before { box-sizing: border-box }
      @keyframes x { from { opacity: 0 } 50% { opacity: 1 } } @media print { body { background: none } }`
    expect(styles('ex:page a c:Stack .', page(frame))).toEqual([])
    expect(styles('ex:page a c:Stack .', { 'index.html': '<head><style>body { margin: 0 }</style></head><body><div id="app"></div></body>', 'main.ts': 'document.body.style.margin = "0"; // el.style.color = 1\nif (el.style.color === "red") go()' })).toEqual([])
    const brand = 'ex:Brand a sty:Theme ; sty:declares [ sty:property "--sem-accent" ; sty:raw "red" ] , [ sty:property "font-family" ; sty:raw "serif" ] . '
    expect(styles(brand + rule('sty:appliesTo c:Button ; sty:when ex:Brand') + rule('sty:appliesTo c:Button ; sty:when sty:Classic'))).toEqual([])
    const tile = 'ex:Tile rdfs:subClassOf sem:Component . ex:r a sem:Rendering ; sem:targets ex:Tile . ex:Map rdfs:subClassOf ext:Island . '
    expect(styles(tile + rule('sty:appliesTo ex:Tile', 'color', 'sty:part "strong" ;') + rule('sty:appliesTo ex:Map', 'color', 'sty:part ".sem-island-mount" ;'))).toEqual([])
    // A class that only derives its properties is still the component it is.
    expect(styles(hero + 'ex:r a sem:Rendering ; sem:targets ex:Hero ; sem:inputOnly true . ' + rule('sty:appliesTo ex:Hero'))).toHaveLength(1)
  })

  it("leaves an island's own styles to its adapter", () => {
    const island = 'ex:page a c:Stack ; c:children ( ex:m ) . ex:m a ext:Island ; ext:adapter ext:Widget ; ext:widget "map" ; c:label "Map" .'
    const map = "import './map.css'\nexport const map = { mount(el) { el.className = 'pin'; el.style.height = '9px'; return { update() {}, destroy() {} } } }"
    expect(styles(island, { 'map.ts': map, 'map.css': '.x { color: red }' })).toEqual([])
    // Imported by the page's script: the rules are the adapter's where it names their classes.
    const sources = (css: string) => ({ 'main.ts': "import { map } from './map.ts'\nimport './all.css'", 'map.ts': map.replace("import './map.css'", ''), 'all.css': css })
    expect(styles(island, sources('.pin--big { color: red }'))).toEqual([])
    expect(styles(island, sources('.hero { color: red }'))).toHaveLength(1)
  })

  it('allows a look that is part of a class, when an exception gives the reason', () => {
    const reason = '[] a um:Exception ; um:component ex:Hero ; um:because "Our block type" . '
    expect(styles(hero + reason + rule('sty:appliesTo ex:Hero'))).toEqual([])
    expect(check(P + hero + reason + rule('sty:appliesTo ex:Hero')).exceptions).toEqual([{ allows: 'ex:Hero', because: 'Our block type' }])
    expect(of(check(P + hero + reason).findings, 'exception')[0]!.message).toContain('allows nothing')
  })
})

describe("Semblance's own site", () => {
  it('says nothing that has no effect', () => {
    const { findings } = checkApp({ ontology, graphs: { 'demo/app.ttl': appGraph, ...galleryFiles } })
    expect(findings.filter((f) => f.severity === 'error' || f.kind === 'not-a-property')).toEqual([])
  })
})

describe('the command', () => {
  it('reports every kind of finding', () => {
    const report = { used: [], exceptions: [], findings: KINDS.map((kind) => ({ kind, severity: 'error' as const, message: kind })) }
    expect(reportLines(report).map((l) => l.trim().replace(/^error\s+/, ''))).toEqual([...KINDS])
  })

  const site = (turtle: string, more = {}) => defineSite({ root: 'https://example.org/app#page', graphs: () => [turtle], ...more })
  const config = join(mkdtempSync(join(tmpdir(), 'semblance-check-')), 'semblance.config.ts')

  it('checks the shapes of what the page hides, written in any style of Turtle', async () => {
    const page = completeSource(EX + `ex:app ex:area ex:A . ex:area rdfs:range ex:Area . ex:A a ex:Area . ex:B a ex:Area .
ex:page a c:Switch ; c:controls ex:app ; c:property ex:area ; c:cases ( ex:a ex:b ) .
ex:a c:when ex:A ; c:content ex:t . ex:b c:when ex:B ; c:content ex:btn .
ex:t a c:Text ; c:label "x" . ex:btn a c:Button . ex:spare a c:Button .`)
    for (const turtle of [page, page.replace(/@prefix\s+([^>]*>)\s*\./g, 'PREFIX $1')]) {
      const shapes = of((await checkSite(config, site(turtle))).findings, 'shape')
      expect(shapes.map((f) => f.message.split(':')[1]).sort(), turtle.slice(0, 20)).toEqual(['btn', 'spare'])
    }
  })

  it('keeps what it found when the page does not render', async () => {
    const report = await checkSite(config, site(completeSource(EX + 'ex:page a c:Stack ; c:lable "x" .'), { prepare: () => { throw new Error('boom') } }))
    expect(report.findings.map((f) => f.kind).sort()).toEqual(['render', 'unknown-term'])
  })

  it("fails a build on HTML or styles of the app's own, and on nothing else", async () => {
    const build = async (turtle: string) => {
      const lines: string[] = []
      return { passed: await afterBuild(config, (l) => void lines.push(l), site(completeSource('@prefix um: <https://semblance.dev/ns/unmanaged#> . ' + EX + turtle))), said: lines.join('\n') }
    }
    const tile = `ex:page a c:Stack ; c:children ( ex:t ) . ex:t a ex:Tile . ex:Tile rdfs:subClassOf sem:Component . ex:r a sem:Rendering ; sem:targets ex:Tile .
ex:r-s a sem:Rule ; sem:implements ex:r ; sem:construct """CONSTRUCT { ?r a rdfhtml:P ; sem:renders $this } WHERE { $this a ex:Tile BIND(IRI(CONCAT(STR($this), "/~root")) AS ?r) }""" .`
    expect(await build(tile)).toMatchObject({ passed: false, said: expect.stringContaining('the build fails') })
    expect(await build(tile + ' [] a um:Exception ; um:component ex:Tile ; um:because "Seats" .')).toMatchObject({ passed: true, said: expect.stringContaining('allowed ex:Tile') })
    expect(await build('ex:page a c:Stack . [] a sty:StyleRule ; sty:appliesTo c:Stack ; sty:declares [ sty:property "gap" ; sty:raw "1px" ] .')).toMatchObject({ passed: false, said: expect.stringMatching(/restyles c:Stack.*the build fails/s) })
    expect((await build('ex:page a c:Stack ; c:lable "x" .')).passed).toBe(true)
  })

  it('writes the guide only where there is none, or nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'semblance-guide-'))
    try {
      writeFileSync(join(dir, 'notes.md'), 'mine')
      expect(() => writeGuide(dir)).toThrow(/not empty and holds no guide/)
      expect(existsSync(join(dir, 'notes.md'))).toBe(true)
      const guide = join(dir, 'guide')
      mkdirSync(guide)
      writeGuide(guide)
      writeGuide(guide)
      expect(existsSync(join(guide, 'components/data-grid.md'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true })
    }
  }, 120_000)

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
      // By an alias of the project's root or src, and what the site's description imports.
      mkdirSync(join(dir, 'src'))
      writeFileSync(join(dir, 'src/tile.ts'), '')
      writeFileSync(join(dir, 'rules.ts'), '')
      writeFileSync(join(dir, 'lib.ts'), "import '@/tile'")
      writeFileSync(join(dir, 'site.config.ts'), "import { functions } from './rules.ts'")
      expect(Object.keys(pageSources(dir, join(dir, 'site.config.ts'))).sort()).toEqual(['app.css', 'index.html', 'lib.ts', 'main.ts', 'rules.ts', 'site.config.ts', 'src/tile.ts'])
      const report = await checkSite(join(dir, 'semblance.config.ts'), defineSite({ root: 'https://example.org/app#page', graphs: () => [app] }))
      expect(of(report.findings, 'shape')[0]).toMatchObject({ severity: 'error', file: 'app.ttl' })
      expect(reportLines(report)[0]).toMatch(/^ {2}error {2}app\.ttl:\d+: ex:f: /)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})
