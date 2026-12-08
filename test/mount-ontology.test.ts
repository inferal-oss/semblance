import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appOntology } from '../src/node/load.ts'
import { ONTOLOGY_FRAME_ROWS, ontologyJelly } from '../src/node/vite.ts'
import { frames } from '../src/jelly/decode.ts'
import { mount, type MountedApp } from '../src/web/mount.ts'
import { slices } from '../src/web/load.ts'

// The app's ontology as the Vite plugin ships it (virtual:semblance/ontology: Jelly, read frame by
// frame in slices) loads the same store as its Turtle (#609), and authored content parses it once.

const read = (f: string) => readFileSync(new URL('../examples/hello/' + f, import.meta.url), 'utf8')
const graphs = [read('tally.ttl'), read('app.ttl')]
const root = 'https://example.org/hello#page'
const subset = appOntology(graphs)
const jelly = ontologyJelly(subset.turtle)
const apps: MountedApp[] = []

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function host() {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="app"></main></body></html>')
  document.adoptedStyleSheets = []
  class Sheet {
    replaceSync() {}
  }
  Object.defineProperty(window, 'CSSStyleSheet', { value: Sheet, configurable: true })
  Object.defineProperty(window, 'requestAnimationFrame', { value: () => 1, configurable: true })
  Object.defineProperty(window, 'cancelAnimationFrame', { value: () => {}, configurable: true })
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal('fetch', async () => new Response(readFileSync(new URL('../rdf-engine/build/wat.wasm', import.meta.url)), { headers: { 'Content-Type': 'application/wasm' } }))
  return { document, element: document.getElementById('app')! }
}

const asJelly = () => ({ jelly: '/assets/ontology.jelly', response: Promise.resolve(new Response(jelly as Uint8Array<ArrayBuffer>)) })

async function mounted(opts: Partial<Parameters<typeof mount>[1]>) {
  const { element } = host()
  const app = await mount(element, { root, graphs, store: 'wat', files: false, fullscreen: false, ...opts })
  apps.push(app)
  return { app, element }
}

describe("the app's ontology as Jelly", () => {
  it('is several frames, so a page reads it in slices', () => {
    const n = [...frames(jelly)].length
    expect(n).toBeGreaterThanOrEqual(Math.floor(subset.kept / ONTOLOGY_FRAME_ROWS))
    expect(n).toBeGreaterThan(1)
  })

  it('loads the store its Turtle loads, and renders the same page', async () => {
    const turtle = await mounted({ ontology: subset.turtle })
    const fromJelly = await mounted({ ontology: asJelly() })
    expect(fromJelly.app.store.match().length).toBe(turtle.app.store.match().length)
    expect(fromJelly.element.innerHTML).toBe(turtle.element.innerHTML)
    expect(fromJelly.element.innerHTML).toContain('0 cups')
  })

  it('authored content: the trusted store is parsed once, the author’s is a copy of it with the authored graphs', async () => {
    const authored = `@prefix ex: <https://example.org/hello#> .\nex:extra a <https://semblance.dev/ns/component#Text> .`
    for (const ontology of [subset.turtle, asJelly()]) {
      const { app } = await mounted({ ontology, authored: [authored] })
      const extra = app.store.factory.namedNode('https://example.org/hello#extra')
      expect(app.trusted).toBeDefined()
      expect(app.trusted).not.toBe(app.store)
      expect(app.trusted!.match(extra).length).toBe(0)
      expect(app.store.match(extra).length).toBe(1)
      // The copy holds everything the trusted store does (the projection adds its own statements to it).
      const has = new Set(app.store.match().map((q) => `${q.subject.value} ${q.predicate.value} ${q.object.value} ${q.graph.value}`))
      const trustedQuads = app.trusted!.match()
      expect(trustedQuads.length).toBeGreaterThan(1000)
      expect(trustedQuads.filter((q) => q.subject.termType !== 'BlankNode' && q.object.termType !== 'BlankNode' && !has.has(`${q.subject.value} ${q.predicate.value} ${q.object.value} ${q.graph.value}`))).toEqual([])
    }
  })

  it('slices: a pause once the budget is spent, none before', async () => {
    const pause = slices(5)
    expect(pause()).toBeUndefined()
    const until = performance.now() + 6
    while (performance.now() < until);
    const p = pause()
    expect(p).toBeInstanceOf(Promise)
    await p
    expect(pause()).toBeUndefined()
  })
})
