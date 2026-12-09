// Faults injected on purpose (#624): a rule that throws on one focus, a reaction that throws, a
// due reaction that throws. Every high-severity engine finding of the 0.1.0 review was an error
// path (#597, #598, #599, #602). Each case runs the site twice with the same graphs, once with the
// fault's flag and once without; after the fault and a later change, the address, the DOM, the
// derived graph, what was stored and a reload from it are the same in both runs.
// (A render worker killed before it reports: test/hosting.test.ts, "inWorker".)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManualClock } from '../src/behaviour/clock.ts'
import { quadKey } from '../src/rdf.ts'
import { BEH, NS } from '../src/ns.ts'
import { type Backend, memoryBackend } from '../src/persistence.ts'
import { browserTab, FAULT, FAULTY_RULE, faultyReaction, mountNavigating } from './harness.ts'

const UI = 'https://semblance.dev/demo#'
const tick = () => new Promise((r) => setTimeout(r, 0))
const storage = (): Record<string, Backend> => ({ [NS.per + 'Session']: memoryBackend(), [NS.per + 'Device']: memoryBackend(), [NS.per + 'Database']: memoryBackend() })

type Site = Awaited<ReturnType<typeof open>>

async function open(start: string, backends: Record<string, Backend>, graphs: (h: { button: string }) => string, clock = new ManualClock()) {
  const tab = browserTab(start)
  const h = await mountNavigating({ location: tab.location, history: tab.history, events: tab.events }, backends, 'sparql', 'oxigraph', clock)
  const f = h.store.factory
  // A button the page shows (the site evaluates what is shown), the same one in every run.
  const button = h.store
    .match(null, f.namedNode(NS.rdf + 'type'), f.namedNode(NS.c + 'Button'), f.defaultGraph())
    .map((q) => q.subject.value)
    .sort()
    .find((b) => h.screen.engine.demand?.(b) && h.screen.index.isShown(b, new Set([UI + 'shell'])))!
  h.runtime.load(graphs({ button }))
  h.shell.flush()
  await tick()
  return { ...h, tab, clock, button, backends }
}

const app = (h: Site) => h.store.factory.namedNode(UI + 'app')
const flag = (h: Site, on: boolean) => {
  const f = h.store.factory
  const q = f.quad(f.namedNode(h.button), f.namedNode(FAULT + 'faults'), f.literal('true'))
  h.runtime.apply(on ? { remove: [], add: [q] } : { remove: [q], add: [] })
}
/** To another page of the site, as a visitor's click on a link would go. */
async function visit(h: Site, page: string, extra: { add?: ReturnType<Site['store']['factory']['quad']>[] } = {}) {
  const f = h.store.factory
  h.runtime.apply({ remove: h.store.match(app(h), f.namedNode(UI + 'page'), null, f.defaultGraph()), add: [...(extra.add ?? []), f.quad(app(h), f.namedNode(UI + 'page'), f.namedNode(UI + page))] })
  h.shell.flush()
  await tick()
}

/** What a visitor and the next visit see of a run. */
async function state(h: Site) {
  await h.persistence!.flush()
  const stored: Record<string, string> = {}
  // What is stored, without when (savedAt: the two runs write at different times).
  const unstamped = (v: string) => v.replace(/"savedAt":\d+,?/, '')
  for (const [scope, b] of Object.entries(h.backends)) for (const k of (await b.keys?.('')) ?? []) stored[`${scope} ${k}`] = unstamped((await b.get(k)) ?? `${(await b.getBytes?.(k))?.length} bytes`)
  return {
    url: h.tab.url,
    html: h.document.getElementById('app')!.innerHTML,
    derived: [...new Set(h.store.match(null, null, null, h.screen.engine.graph).map(quadKey))].sort(),
    stored,
  }
}

/** The site again at the run's address, from what it stored. */
async function reload(h: Site, graphs: (h: { button: string }) => string) {
  const again = await open(h.tab.url, h.backends, graphs)
  return { url: again.tab.url, html: again.document.getElementById('app')!.innerHTML }
}

afterEach(() => vi.restoreAllMocks())

/** Two runs' states alike, each part on its own so a difference says where it is. */
function expectSame(a: Awaited<ReturnType<typeof state>>, b: Awaited<ReturnType<typeof state>>) {
  expect(a.url).toBe(b.url)
  const only = (x: string[], y: string[]) => x.filter((k) => !y.includes(k))
  expect({ onlyWithFault: only(a.derived, b.derived), onlyWithout: only(b.derived, a.derived) }).toEqual({ onlyWithFault: [], onlyWithout: [] })
  const keys = [...new Set([...Object.keys(a.stored), ...Object.keys(b.stored)])].sort()
  expect(keys.filter((k) => a.stored[k] !== b.stored[k]).map((k) => ({ k, withFault: a.stored[k]?.slice(0, 400), without: b.stored[k]?.slice(0, 400) }))).toEqual([])
  expect(a.html).toBe(b.html)
}

describe('a fault injected, then a later change: the site is as if the fault had not happened', () => {
  it('a rule that throws on one focus', async () => {
    const graphs = () => FAULTY_RULE
    const run = async (fault: boolean) => {
      const h = await open('/', storage(), graphs)
      const f = h.store.factory
      const flagged = f.quad(f.namedNode(h.button), f.namedNode(FAULT + 'faults'), f.literal('true'))
      // The flag comes with a change to the page, in one tick: the rule throws there.
      if (fault) await expect(visit(h, 'Docs', { add: [flagged] })).rejects.toThrow(/blank node/)
      else await visit(h, 'Docs')
      h.shell.flush()
      await tick()
      if (fault) flag(h, false)
      await visit(h, 'Components')
      return h
    }
    const broken = await run(true)
    const clean = await run(false)
    expectSame(await state(broken), await state(clean))
    expect(await reload(broken, graphs)).toEqual(await reload(clean, graphs))
  }, 600_000)

  it('a reaction that throws: none of its event stays', async () => {
    const graphs = ({ button }: { button: string }) => faultyReaction('Click', BEH.Click, button)
    const run = async (fault: boolean) => {
      const h = await open('/', storage(), graphs)
      flag(h, true)
      if (fault) expect(() => h.bus.emit(BEH.Click, h.button)).toThrow(/injected fault/)
      h.shell.flush()
      flag(h, false)
      await visit(h, 'Docs')
      return h
    }
    const broken = await run(true)
    const clean = await run(false)
    expectSame(await state(broken), await state(clean))
    expect(await reload(broken, graphs)).toEqual(await reload(clean, graphs))
  }, 600_000)

  it('a due reaction that throws: it is reported and spent, and the timer goes on', async () => {
    const at = (clock: ManualClock) => new Date(clock.now() + 1000).toISOString()
    const clock = () => new ManualClock()
    const graphs = ({ button }: { button: string }) => faultyReaction('Due', NS.beh + 'Due', button)
    const run = async (fault: boolean) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const c = clock()
      const h = await open('/', storage(), graphs, c)
      const f = h.store.factory
      if (fault) flag(h, true)
      h.runtime.apply({ remove: [], add: [f.quad(f.namedNode(h.button), f.namedNode(NS.beh + 'dueAt'), f.literal(at(c), f.namedNode(NS.xsd + 'dateTime')))] })
      c.advance(1000)
      h.shell.flush()
      // Spent either way: the due time is gone.
      expect(h.store.match(f.namedNode(h.button), f.namedNode(NS.beh + 'dueAt'), null, f.defaultGraph())).toEqual([])
      if (fault) expect(errors.mock.calls.map((a) => String(a.join(' '))).join('\n')).toMatch(/injected fault/)
      errors.mockRestore()
      if (fault) flag(h, false)
      await visit(h, 'Docs')
      return h
    }
    const broken = await run(true)
    const clean = await run(false)
    expectSame(await state(broken), await state(clean))
  }, 600_000)
})
