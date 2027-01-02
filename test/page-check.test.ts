import { afterEach, describe, expect, it, vi } from 'vitest'
import { completeSource } from '../src/sandbox.ts'
import { mount, type MountedApp, type MountOptions } from '../src/web/mount.ts'
import { sheetViolations, VIOLATIONS_ATTRIBUTE, VIOLATIONS_TAG } from '../src/web/page-check.ts'
import { pageHost } from './harness.ts'

// The page says what on it is HTML of the app's own (#731, src/web/page-check.ts): on the page, as text.

const PAGE = '<!doctype html><html><head></head><body><div id="app"></div></body></html>'
const P = '@prefix um: <https://semblance.dev/ns/unmanaged#> . @prefix ex: <https://example.org/app#> .\n'
const slot = 'ex:page a c:Stack ; c:children ( ex:t ex:h ) . ex:t a c:Text ; c:label "Hello" . ex:h a c:HostSlot ; c:slotName "extra" .'
const tile = `ex:page a c:Stack ; c:children ( ex:x ) . ex:x a ex:Tile . ex:Tile rdfs:subClassOf sem:Component ; sem:slug "ex-tile" .
ex:r a sem:Rendering ; sem:targets ex:Tile ; sem:stratum 0 . ex:r-s a sem:Rule ; sem:implements ex:r ;
  sem:construct """PREFIX ex: <https://example.org/app#> CONSTRUCT { ?r a rdfhtml:P ; sem:renders $this } WHERE { $this a ex:Tile BIND(IRI(CONCAT(STR($this), "/~root")) AS ?r) }""" .`

let app: MountedApp | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function open(turtle: string, more: Partial<MountOptions> = {}) {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { document: doc, element } = pageHost(PAGE)
  app = await mount(element, { root: 'https://example.org/app#page', graphs: [completeSource(P + turtle)], ...more })
  return { doc, app, said, banner: () => doc.querySelector(VIOLATIONS_TAG) }
}

describe('the page', () => {
  it('says what host code put on it, first and as text, until it is gone', async () => {
    const { doc, app, said, banner } = await open(slot)
    await new Promise((ok) => setTimeout(ok, 700))
    expect(banner()).toBeNull()
    const card = doc.createElement('div')
    card.innerHTML = '<h2>Plan</h2><p>Pro</p>'
    app.renderer.host.querySelector('[data-sem-c]')!.append(card)
    await vi.waitFor(() => expect(banner()).not.toBeNull(), 3000)
    expect(doc.body.firstElementChild).toBe(banner())
    expect(banner()!.textContent).toMatch(/breaks a rule.*build fails.*put on the page by host code.*ext:Island.*npx semblance check/s)
    expect(doc.documentElement.getAttribute(VIOLATIONS_ATTRIBUTE)).toBe('1')
    expect(said).toHaveBeenCalledTimes(1)
    card.remove()
    await vi.waitFor(() => expect(banner()).toBeNull(), 3000)
    expect(doc.documentElement.hasAttribute(VIOLATIONS_ATTRIBUTE)).toBe(false)
  })

  it('says which component renders HTML of its own, unless there is a reason', async () => {
    const { banner } = await open(tile)
    await vi.waitFor(() => expect(banner()?.textContent).toContain('the component Tile renders HTML of its own: <p>'), 3000)
    app!.unmount()
    const allowed = await open(tile + ' [] a um:Exception ; um:component ex:Tile ; um:because "Seats at their places" .')
    await new Promise((ok) => setTimeout(ok, 900))
    expect(allowed.banner()).toBeNull()
  })

  const widget = (html: string) => ({ w: { mount: (el: Element) => ((el.innerHTML = html), { update() {}, destroy() {} }) } })
  const island = 'a ext:Island ; ext:adapter ext:Widget ; ext:widget "w" ; c:label "W" .'
  it('allows an island, and not one that holds the page', async () => {
    const one = await open(`ex:page a c:Stack ; c:children ( ex:i ) . ex:i ${island}`, { widgets: widget('<button>+</button><p>map</p>') })
    await new Promise((ok) => setTimeout(ok, 900))
    expect(one.banner()).toBeNull()
    one.app.unmount()
    const page = await open(`ex:page a c:Stack ; c:children ( ex:i ) . ex:i ${island}`, { widgets: widget('<nav></nav><h1>App</h1><table></table>') })
    await vi.waitFor(() => expect(page.banner()?.textContent).toContain('holds the page'), 3000)
  })

  it('says what styles go over the components, in the graph and in the stylesheets', async () => {
    const text = 'ex:page a c:Stack ; c:children ( ex:t ) . ex:t a c:Text ; c:label "Hello" . '
    const { banner } = await open(text + '[] a sty:StyleRule ; sty:appliesTo c:Text ; sty:declares [ sty:property "color" ; sty:raw "red" ] .')
    await vi.waitFor(() => expect(banner()?.textContent).toMatch(/a style rule goes over Text: color.*Instead of CSS/s), 3000)
    app!.unmount()
    const clean = await open(text + 'ex:Brand a sty:Theme ; sty:declares [ sty:property "--sem-accent" ; sty:raw "red" ] . [] a sty:StyleRule ; sty:appliesTo c:Text ; sty:when ex:Brand ; sty:declares [ sty:property "color" ; sty:raw "red" ] .')
    // linkedom has no CSSOM: the sheets are as a browser gives them.
    const css = (selectorText: string, property = 'color') => ({ selectorText, style: [property] })
    const sheets = (...rules: object[]) => Object.defineProperty(clean.doc, 'styleSheets', { configurable: true, value: [{ ownerNode: null, cssRules: rules }, { get cssRules() { throw new Error('another origin') } }] })
    sheets(css('body'), css('.nowhere p'), css('*', 'box-sizing'))
    expect(sheetViolations(clean.app.renderer)).toEqual([])
    sheets({ cssRules: [css('#app p:hover')] }, css('button'))
    expect(sheetViolations(clean.app.renderer)).toMatchObject([{ what: '1 rule of CSS over the page\'s components: #app p:hover' }])
    await new Promise((ok) => setTimeout(ok, 700))
  })

  it('says nothing when told not to, nor in a production build', async () => {
    const off = await open(tile, { check: false })
    await new Promise((ok) => setTimeout(ok, 900))
    expect(off.banner()).toBeNull()
    off.app.unmount()
    vi.stubEnv('NODE_ENV', 'production')
    const production = await open(tile)
    await new Promise((ok) => setTimeout(ok, 900))
    expect(production.banner()).toBeNull()
    vi.unstubAllEnvs()
  })
})
