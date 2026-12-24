// Semblance DevTools (packages/devtools): the page's registry, the agent as the panel evaluates it
// there, and the panel driven over that connection, with a second app as the inspected page.
import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVTOOLS_REGISTRY, exposeToDevtools, type DevtoolsRegistry } from '../src/devtools.ts'
import { appOntology } from '../src/node/load.ts'
import { mount, type MountedApp, type MountOptions } from '../src/web/mount.ts'
import { Connection } from '../packages/devtools/src/connection.ts'
import { Panel } from '../packages/devtools/src/panel.ts'

const read = (f: string) => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const HELLO = 'https://example.org/hello#'
const DT = 'https://semblance.dev/ns/devtools#'
const hello = [read('examples/hello/tally.ttl'), read('examples/hello/app.ttl')]
const panelGraph = read('packages/devtools/src/panel.ttl')
const apps: MountedApp[] = []
const registry = () => (globalThis as { [DEVTOOLS_REGISTRY]?: DevtoolsRegistry })[DEVTOOLS_REGISTRY]

beforeEach(() => void delete (globalThis as { [DEVTOOLS_REGISTRY]?: DevtoolsRegistry })[DEVTOOLS_REGISTRY])
afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function mounted(opts: MountOptions) {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="app"></main></body></html>')
  document.adoptedStyleSheets = []
  Object.defineProperty(window, 'CSSStyleSheet', { value: class { replaceSync() {} }, configurable: true })
  Object.defineProperty(window, 'requestAnimationFrame', { value: () => 1, configurable: true })
  Object.defineProperty(window, 'cancelAnimationFrame', { value: () => {}, configurable: true })
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal('fetch', async () => new Response(readFileSync(new URL('../rdf-engine/build/wat.wasm', import.meta.url)), { headers: { 'Content-Type': 'application/wasm' } }))
  const app = await mount(document.getElementById('app')!, { store: 'wat', files: false, fullscreen: false, ontology: appOntology(opts.graphs!).turtle, ...opts })
  apps.push(app)
  const click = (el: Element) => void el.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }))
  return { app, document, click }
}
const inspected = (devtools = true) => mounted({ root: HELLO + 'page', graphs: hello, devtools })

/** Evaluated as DevTools does: a string in the page's global scope, a JSON answer. */
function connect() {
  const sent: string[] = []
  const connection = new Connection(async (expression) => {
    sent.push(expression)
    const value = (0, eval)(expression)
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  })
  return { connection, sent }
}

async function panel(find?: () => Promise<number>, exposed = true) {
  const page = await inspected(exposed)
  const tool = await mounted({ root: DT + 'panel', graphs: [panelGraph], devtools: false })
  const { connection, sent } = connect()
  return { page, tool, sent, panel: new Panel(tool.app, connection, find), text: () => tool.document.getElementById('app')!.textContent! }
}

describe('the registry', () => {
  it('has an app until it is unmounted, unless it is kept out', async () => {
    await inspected(false)
    expect(registry()).toBeUndefined()
    const { app } = await inspected()
    expect([...registry()!.apps.values()].map((a) => [a.root, a.runtime])).toEqual([[HELLO + 'page', app.runtime]])
    app.unmount()
    expect(registry()!.apps.size).toBe(0)
  })
})

describe('the default', () => {
  it('exposes an app in every build but a production one, which can ask for it', async () => {
    const page = (devtools?: boolean) => mounted({ root: HELLO + 'page', graphs: hello, ...(devtools === undefined ? {} : { devtools }) })
    vi.stubEnv('NODE_ENV', 'production')
    await page()
    expect(registry()).toBeUndefined()
    await page(true)
    expect(registry()!.apps.size).toBe(1)
    vi.stubEnv('NODE_ENV', 'development')
    await page()
    expect(registry()!.apps.size).toBe(2)
  })
})

describe('the connection', () => {
  it('finds nothing on a page without an app, and sends the agent once', async () => {
    const { connection, sent } = connect()
    expect(await connection.ask('poll', 0)).toBeNull()
    await inspected()
    expect((await connection.ask('poll', 0))!.apps).toMatchObject([{ root: HELLO + 'page' }])
    const before = sent.length
    await connection.ask('poll', 0)
    expect(sent.length).toBe(before + 1)
    expect(sent.at(-1)!.length).toBeLessThan(400)
  })

  it('reads the page without writing to its graph', async () => {
    const { app } = await inspected()
    const { connection } = connect()
    const before = app.store.match().length
    const id = (await connection.ask('poll', 0))!.apps[0]!.id
    const tree = (await connection.ask('tree', id))!
    expect(tree[0]).toMatchObject({ iri: HELLO + 'page', type: 'https://semblance.dev/ns/component#Stack' })
    expect(tree.find((n) => n.iri === HELLO + 'drink')).toMatchObject({ label: 'Have another', parent: 0 })
    expect(await connection.ask('describe', id, HELLO + 'cups')).toContainEqual(expect.objectContaining({ predicate: HELLO + 'unit', value: 'cups', kind: 'literal' }))
    expect(app.store.match().length).toBe(before)
  })
})

describe('a turn', () => {
  it('says which reactions were tried, those that did nothing included', async () => {
    const { app, document, click } = await inspected()
    const { connection } = connect()
    await connection.ask('poll', 0)
    click([...document.querySelectorAll('button')].find((b) => b.textContent!.includes('Have another'))!)
    const f = app.store.factory
    const value = f.namedNode('https://semblance.dev/ns/component#value')
    // With no count to add to, the same reaction matches and asks for nothing.
    app.runtime.apply({ add: [], remove: app.store.match(f.namedNode(HELLO + 'cups'), value, null) })
    app.bus.emit('https://semblance.dev/ns/behaviour#Click', HELLO + 'drink')
    const { turns } = (await connection.ask('poll', 0))!
    expect(turns).toHaveLength(2)
    expect(turns[0]).toMatchObject({ target: HELLO + 'drink', recorded: true })
    // The framework's own general reactions to a click are tried as well.
    expect(turns[0]!.tried).toContainEqual(expect.objectContaining({ reaction: HELLO + 'Drink', added: 1, removed: 1 }))
    expect(turns[0]!.tried.filter((r) => r.added || r.removed)).toHaveLength(1)
    expect(turns[1]).toMatchObject({ recorded: false, added: 0, removed: 0 })
    expect(turns[1]!.tried).toContainEqual(expect.objectContaining({ reaction: HELLO + 'Drink', added: 0, removed: 0 }))
    expect((await connection.ask('poll', turns[0]!.sequence))!.turns).toHaveLength(1)
  })
})

describe('the panel', () => {
  it('shows the components, what the graph says about the selected one, and each interaction', async () => {
    const h = await panel()
    await h.panel.step()
    expect(h.text()).toContain('page')
    const f = h.tool.app.store.factory
    const nn = (iri: string) => f.namedNode(iri)
    const node = (iri: string) => h.tool.app.store.match(null, nn(DT + 'iri'), f.literal(iri))[0]!.subject.value
    // Open the page's root, and select the tally, as a person does.
    h.tool.app.runtime.apply({ add: [f.quad(nn(DT + 'tree'), nn('https://semblance.dev/ns/component#expandedNode'), nn(node(HELLO + 'page')))], remove: [] })
    h.tool.app.flush()
    expect(h.text()).toContain('Coffee today')
    const label = [...h.tool.document.querySelectorAll('button')].find((b) => b.textContent!.includes('Coffee today'))!
    h.tool.click(label)
    await h.panel.follow()
    h.tool.app.flush()
    expect(h.text()).toContain('"cups"')
    // The inspected app's reactions and components are records here: none came alive.
    expect(h.tool.app.store.match(nn(HELLO + 'Drink'), null, null)).toEqual([])
    h.page.click([...h.page.document.querySelectorAll('button')].find((b) => b.textContent!.includes('Have another'))!)
    await h.panel.step()
    expect(h.tool.app.store.match(null, nn(DT + 'outcome'), null).map((q) => q.object.value)).toEqual(['+1 −1'])
    // A page loaded anew starts over.
    h.page.app.unmount()
    await h.panel.step()
    expect(h.tool.app.store.match(null, nn(DT + 'outcome'), null)).toEqual([])
  })

  it('offers the debugger when no app is exposed, and says how the search ended', async () => {
    let answer: () => Promise<number> = async () => 0
    const h = await panel(() => answer(), false)
    const find = async () => {
      h.tool.click([...h.tool.document.querySelectorAll('button')].find((b) => b.textContent!.includes('Find it with the debugger'))!)
      await h.panel.search()
      h.tool.app.flush()
    }
    await h.panel.step()
    expect(h.text()).toContain('No Semblance app offers itself here')
    await find()
    expect(h.text()).toContain('found no Semblance app either')
    answer = async () => { throw new Error('Another debugger is attached') }
    await find()
    expect(h.text()).toContain('Another debugger is attached')
    // What the search does when it finds one: the app is in the registry, and the panel shows it.
    answer = async () => {
      const { runtime, projection, renderer, bus } = h.page.app
      exposeToDevtools({ root: HELLO + 'page', runtime, projection, renderer, bus, flush: () => renderer.flush() })
      return 1
    }
    await find()
    expect(h.text()).toContain('Interactions')
    expect(h.text()).not.toContain('No Semblance app offers itself here')
  })

  it('shows the app picked, or the one an element selected in Elements is in', async () => {
    const h = await panel()
    await h.page.app.unmount()
    const first = await inspected()
    await h.panel.step()
    expect(h.tool.document.querySelectorAll('option')).toHaveLength(1)
    // One that comes later (a live example once in view) is offered too.
    const second = await inspected()
    await h.panel.step()
    expect(h.tool.document.querySelectorAll('option')).toHaveLength(2)
    first.click([...first.document.querySelectorAll('button')].find((b) => b.textContent!.includes('Have another'))!)
    await h.panel.step()
    const f = h.tool.app.store.factory
    const outcomes = () => h.tool.app.store.match(null, f.namedNode(DT + 'outcome'), null).length
    expect(outcomes()).toBe(1)
    vi.stubGlobal('$0', second.document.querySelector('button'))
    await h.panel.fromElements()
    expect(outcomes()).toBe(0)
    const picked = h.tool.app.store.match(f.namedNode(DT + 'session'), f.namedNode(DT + 'selected'), null)[0]!.object
    expect(h.tool.app.store.match(picked as never, f.namedNode(DT + 'iri'), null)[0]!.object.value).toBe(HELLO + 'drink')
  })
})
