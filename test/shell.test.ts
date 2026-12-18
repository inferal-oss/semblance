import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { Parser } from 'n3'
import { CONFIGS } from '../bench/scenarios.ts'
import { describe, expect, it } from 'vitest'
import { observationsTurtle } from '../bench/observations.ts'
import type { Row } from '../bench/scenarios.ts'
import { EventBus } from '../src/behaviour/events.ts'
import { EX, todoApp, todoOps, todoReactions } from '../src/examples/todo.ts'
import { loadStore } from '../src/node/load.ts'
import { A11Y, MOD, NS, PERF_GRAPH, SEM, STY } from '../src/ns.ts'
import { toHTML } from '../src/render/serialize.ts'
import { mountShell, mountSite } from './harness.ts'

const UI = 'https://semblance.dev/demo#'

describe('the demo shell is a component graph', () => {
  it('renders every part of the interface from the graph', () => {
    const shell = mountShell()
    const { document, showPage } = shell
    const kinds = () => new Set([...document.querySelectorAll('[data-sem-c]')].map((e) => (e as HTMLElement).getAttribute('data-sem-c')))
    for (const k of ['app-bar', 'graph-mark', 'theme-switcher', 'segmented', 'toggle', 'switch', 'metrics', 'card', 'tabs', 'flippable', 'query-view', 'window']) {
      expect(kinds(), k).toContain(k)
    }
    const { fire } = shell
    fire([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Engine')!, 'click')
    for (const k of ['choice', 'chips']) expect(kinds(), k).toContain(k)
    showPage('Performance')
    for (const k of ['bar-chart', 'heatmap', 'line-chart', 'finding-list', 'progress', 'text-field']) expect(kinds(), k).toContain(k)
    // the logo is SVG built from the svg: vocabulary
    expect(document.querySelector('[data-sem-c=graph-mark]')!.localName).toBe('svg')
    // tooltip annotations are projected by the tooltip layer
    expect(document.querySelector('.sem-detach')!.getAttribute('data-sem-tooltip')).toBe('Open Inspector in a window')
  })

  it('inspects whatever is hovered (unrecorded event → graph → query view + highlight)', () => {
    const { document, fire, value, bus } = mountShell()
    const label = document.querySelector('[data-sem-c=list-item] label')!
    fire(label, 'mouseover')
    expect(value(UI + 'inspecting')).toBe(`${EX}todos/~i-${encodeURIComponent(EX + 't1')}/~label`)
    expect(label.getAttribute('data-sem-highlighted')).toBe('true')
    expect(document.querySelector('[data-sem-c=query-view]')!.textContent).toContain('# rendered element (RDF/HTML)')
    expect(bus.recent(5)).toHaveLength(0) // hovers stay out of the change log
  })

  it('detaches a tab into a window, moves it, and docks it back by provenance', () => {
    const { document, fire, window, store } = mountShell()
    const stats = () => document.querySelector('[data-sem-c=stream-stats]')
    fire([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Activity')!, 'click')
    const before = stats()
    expect(before).not.toBeNull()
    // The tools are a window too; this is the one minted for the tab.
    const activity = () => [...document.querySelectorAll('[data-sem-c=window]')].find((w) => w.querySelector('.sem-window-bar strong')!.textContent === 'Activity')
    fire(document.querySelector('[aria-label="Open Activity in a window"]')!, 'click')
    const win = activity()!
    expect(win.querySelector('.sem-window-bar strong')!.textContent).toBe('Activity')
    expect(win.contains(stats())).toBe(true)
    expect(stats()).toBe(before) // the same DOM moved into the window
    win.querySelector('.sem-window-bar')!.dispatchEvent(new window.CustomEvent('sem-move', { bubbles: true, detail: { x: 300, y: 200 } }))
    expect(activity()!.getAttribute('style')).toContain('left: 300px; top: 200px')
    fire(activity()!.querySelector('.sem-window-control')!, 'click')
    expect(activity()).toBeUndefined()
    expect(document.querySelector('[role=tab][aria-selected=true]')!.textContent).toBe('Activity')
    expect(stats()).toBe(before)
    // geometry outlives the window: re-detaching reopens where it was
    fire(document.querySelector('[aria-label="Open Activity in a window"]')!, 'click')
    expect(activity()!.getAttribute('style')).toContain('left: 300px')
    expect(store.match(null, store.factory.namedNode(NS.c + 'detached'), null).length).toBe(1)
  })

  it('evaluates only what is shown, and catches up when it is shown', () => {
    const { document, screen, showPage, fire } = mountShell()
    // Runs of every implementation of a rendering (SPARQL or function, whichever is preferred).
    const runs = (rendering: string) => [...screen.engine.stats.byRule].filter(([iri]) => iri.startsWith(NS.c + rendering.replace(/-(fn|sparql)$/, '') + '-')).reduce((n, [, s]) => n + s.runs, 0)
    // The Performance page and the hidden Activity / Change log tabs were never evaluated.
    expect(runs('BarChartRendering-fn')).toBe(0)
    expect(runs('StreamStatsOnScreen-sparql')).toBe(0)
    expect(document.querySelector('[data-sem-c=bar-chart]')).toBeNull()
    // Interactions while hidden do not evaluate them either...
    fire(document.querySelector('[data-sem-c=list-item] input')!, 'change')
    expect(runs('StreamStatsOnScreen-sparql')).toBe(0)
    // ...until they are shown.
    fire([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Activity')!, 'click')
    expect(runs('StreamStatsOnScreen-sparql')).toBeGreaterThan(0)
    expect(document.querySelector('[data-sem-c=stream-stats]')!.textContent).toMatch(/events/)
    showPage('Performance')
    expect(document.querySelector('[data-sem-c=bar-chart]')).not.toBeNull()
  })

  it('keeps the cost of a toggle constant as the app and its history grow', () => {
    const { document, fire, screen, runtime, store, shell } = mountShell()
    // Every triple a pattern match hands back is work: a scan over a growing set shows up here.
    let triplesRead = 0
    const match = store.match.bind(store)
    store.match = (...args: Parameters<typeof match>) => {
      const quads = match(...args)
      triplesRead += quads.length
      return quads
    }
    const toggle = () => {
      const box = document.querySelector('[data-sem-c=list-item] input') as HTMLInputElement
      const stats = { ...screen.engine.stats }
      const ops = shell.ops
      const read = triplesRead
      box.checked = !box.checked
      fire(box, 'change')
      return {
        ruleRuns: screen.engine.stats.ruleRuns - stats.ruleRuns,
        triplesWritten: screen.engine.stats.derivedAdded - stats.derivedAdded + screen.engine.stats.derivedRemoved - stats.derivedRemoved,
        triplesRead: triplesRead - read,
        domOps: shell.ops - ops,
      }
    }
    // Past every window that looks back over the log (announcements read the 50 newest).
    const field = document.querySelector('[data-sem-c=text-field] input') as HTMLInputElement
    for (let i = 0; i < 60; i++) {
      field.value = 'w'.repeat((i % 5) + 1)
      fire(field, 'input')
    }
    toggle()
    const before = toggle()
    // Grow everything a toggle should not depend on: the list, and the event history.
    const ops = todoOps(store)
    const more = Array.from({ length: 300 }, (_, i) => ops.addItem(`more-${i}`, `More ${i}`, 1000 + i))
    runtime.apply({ remove: [], add: more.flatMap((d) => d.add) })
    const input = document.querySelector('[data-sem-c=text-field] input') as HTMLInputElement
    for (let i = 0; i < 100; i++) {
      input.value = 'x'.repeat(i)
      fire(input, 'input')
    }
    shell.flush()
    toggle()
    expect(toggle()).toEqual(before)
    expect(before.ruleRuns).toBeLessThanOrEqual(4)
    expect(before.domOps).toBeLessThanOrEqual(2)
  })

  it('warms only what declares sem:warm sem:Eager in idle time', () => {
    const { document, runtime, screen, store } = mountShell()
    // The tools' tabs are lazy in the demo; declare them eager here.
    const f = store.factory
    runtime.apply({ remove: store.match(f.namedNode(UI + 'views'), f.namedNode(NS.sem + 'warm'), null), add: [f.quad(f.namedNode(UI + 'views'), f.namedNode(NS.sem + 'warm'), f.namedNode(NS.sem + 'Eager'))] })
    // Runs of every implementation of a rendering (SPARQL or function, whichever is preferred).
    const runs = (rendering: string) => [...screen.engine.stats.byRule].filter(([iri]) => iri.startsWith(NS.c + rendering.replace(/-(fn|sparql)$/, '') + '-')).reduce((n, [, s]) => n + s.runs, 0)
    while (runtime.warm(50)) {}
    // The tools' hidden tabs (eager) are ready before they are shown...
    expect(runs('StreamStatsOnScreen-fn')).toBeGreaterThan(0)
    // ...the gallery (lazy, the default) is not evaluated until a group is shown.
    expect(runs('SwatchesRendering-fn')).toBe(0)
    expect(document.querySelector('[data-sem-c=swatches]')).toBeNull()
  })

  it('evaluates what declares sem:afterPaint after the page has painted, and then the same (#716)', () => {
    const run = (paintFirst: boolean) => {
      const { document, runtime, shell, fire } = mountShell()
      runtime.paintFirst = paintFirst
      runtime.painted()
      const walkthroughs = () => [...document.querySelectorAll('[data-sem-c=walkthrough]')].filter((e) => !e.closest('[hidden]')).map((e) => e.querySelectorAll('.sem-line').length)
      const item = (name: string) => [...document.querySelectorAll('[data-sem-c=nav-list] button')].find((b) => b.textContent === name)!
      // Another example: the page is patched with the example and without its walkthrough (under it)...
      fire(item('Spreadsheet'), 'click')
      const first = walkthroughs()
      const waited = runtime.painted()
      // ...which comes once the browser has painted.
      runtime.afterPaint()
      shell.flush()
      const after = walkthroughs()
      // Going on to another and back: the walkthrough is no longer shown, and waits again.
      fire(item('Chat'), 'click')
      runtime.painted()
      fire(item('Spreadsheet'), 'click')
      const again = runtime.painted()
      runtime.afterPaint()
      shell.flush()
      return { first, waited, after, again, html: document.querySelector('[data-sem-c=walkthrough]:not([hidden] *)')?.outerHTML }
    }
    const painting = run(true)
    const off = run(false)
    expect(painting.first).toEqual([])
    expect(painting.waited).toBe(true)
    expect(painting.after).toEqual([326])
    expect(painting.again).toBe(true)
    expect(off.first).toEqual([326])
    expect(off.waited).toBe(false)
    expect(painting.html).toBe(off.html)
  })

  it('switches pages and theme through the same kind of control', () => {
    const { document, fire, value } = mountShell()
    const button = (text: string) => [...document.querySelectorAll('[data-sem-c=segmented] button, [data-sem-c=theme-switcher] button')].find((b) => b.textContent!.includes(text))!
    fire(button('Docs'), 'click')
    expect(value(UI + 'page')).toBe(UI + 'Docs')
    expect((document.querySelector('[data-sem-c=switch] > div:nth-child(1)') as HTMLElement).hasAttribute('hidden')).toBe(true)
    fire(button('Night'), 'click')
    expect(value(NS.sty + 'colorScheme')).toBe(NS.sty + 'Dark')
  })

  it('projects observations written to the perf graph into charts and findings', () => {
    const { document, runtime, shell, showPage } = mountShell()
    showPage('Performance')
    const rows: Row[] = ['hybrid · function', 'n3 · function', 'oxigraph · sparql · bulk'].flatMap((config, i) => [
      { env: 'test', config, size: 100, scenario: 'initial render', engineMs: 10 * (i + 1), domMs: 1, ruleRuns: 1, derived: 1 },
      { env: 'test', config, size: 100, scenario: 'reorder item', engineMs: 6 * (i + 1) ** 2, domMs: 0.5, ruleRuns: 1, derived: 1 },
    ])
    runtime.write(PERF_GRAPH, { remove: [], add: new Parser().parse(observationsTurtle(rows, undefined, [100])) as never })
    shell.flush()
    const bars = document.querySelectorAll('[data-sem-c=bar-chart]')[0]!
    expect(bars.querySelectorAll('.sem-seg').length).toBe(6) // 3 measured configurations × (engine, DOM)
    expect(bars.querySelectorAll('.sem-pending').length).toBe(CONFIGS.length - 3) // planned but not measured
    expect(document.querySelectorAll('[data-sem-c=heatmap] td.sem-flagged').length).toBe(2) // 24.5 and 54.5 ms reorders
    expect(document.querySelector('[data-sem-c=finding-list]')!.textContent).toContain('At 100 items, hybrid · function renders from scratch in 11 ms, 2.8× faster than oxigraph · sparql · bulk (31 ms).')
  })

  it('draws the scaling chart once there are two sizes, tooltips included (and settles)', () => {
    const { document, runtime, shell, showPage } = mountShell()
    showPage('Performance')
    const rows: Row[] = [100, 300].flatMap((size) =>
      ['hybrid · function', 'n3 · function'].map((config, i) => ({ env: 'test', config, size, scenario: 'initial render', engineMs: (size / 10) * (i + 1), domMs: 1, ruleRuns: 1, derived: 1 })),
    )
    runtime.write(PERF_GRAPH, { remove: [], add: new Parser().parse(observationsTurtle(rows, undefined, [100, 300])) as never })
    shell.flush()
    const chart = document.querySelector('[data-sem-c=line-chart]')!
    // A point per size and configuration, each but the last of its line joined to the next (#384: an axis chart).
    expect(chart.querySelectorAll('.sem-line-point')).toHaveLength(4)
    expect(chart.querySelectorAll('.sem-line-point .sem-segment')).toHaveLength(2)
    expect(chart.querySelector('.sem-line-point')!.getAttribute('data-sem-tooltip')).toBe('100 · hybrid · function: 11 ms')
  })
})

describe('intent preloading (sem:OnIntent)', () => {
  it('evaluates a gallery group when its navigation item is pointed at, before the click', async () => {
    const { attachIntent } = await import('../src/intent.ts')
    const { document, fire, runtime, screen, shell, showPage } = mountShell()
    attachIntent(runtime, shell, { idle: (run) => run(1_000), flush: () => shell.flush() })
    showPage('Components')
    // Runs of every implementation of a rendering (SPARQL or function, whichever is preferred).
    const runs = (rendering: string) => [...screen.engine.stats.byRule].filter(([iri]) => iri.startsWith(NS.c + rendering.replace(/-(fn|sparql)$/, '') + '-')).reduce((n, [, s]) => n + s.runs, 0)
    const nav = (name: string) => [...document.querySelectorAll('[data-sem-c=nav-list] button')].find((b) => b.textContent!.trim() === name)!
    expect(runs('TableRendering')).toBe(0)
    fire(nav('Data'), 'pointerover')
    // Evaluated and built ahead of the click, set aside out of the document (c:caseRetention); nothing else was.
    expect(runs('TableRendering')).toBeGreaterThan(0)
    expect(document.querySelector('[data-sem-c=table]')).toBeNull()
    expect(runs('TreeRendering-fn') + runs('TreeRendering-sparql')).toBeGreaterThan(0)
    expect(runs('AccordionRendering-fn') + runs('AccordionRendering-sparql')).toBe(0)
    const before = screen.engine.stats.ruleRuns
    fire(nav('Data'), 'click')
    expect(document.querySelector('[data-sem-c=table]')!.closest('[hidden]')).toBeNull()
    // The click only switches the case: the page is already there.
    expect(screen.engine.stats.ruleRuns - before).toBeLessThan(40)
  })
})

describe('the order of anticipation (#436)', () => {
  // What is built first, of these contents, as idle time comes a step at a time.
  const order = async (h: ReturnType<typeof mountShell>, contents: string[]) => {
    const { anticipate } = await import('../src/intent.ts')
    const steps: ((budgetMs: number) => void)[] = []
    anticipate(h.runtime, { idle: (run) => void steps.push(run), flush: () => h.shell.flush() })
    const seen: string[] = []
    while (steps.length) {
      steps.shift()!(1_000)
      for (const c of contents) if (!seen.includes(c) && h.screen.index.rootOf(UI + c) !== undefined) seen.push(c)
    }
    return seen
  }

  it('prepares what is nearest first, across the section list and the sections, and nothing further (#553)', async () => {
    // On the first example: the next example and the section before Examples (Reference), each one
    // away, then the example two away. Not the third example, nor Components (two sections away).
    const h = mountShell()
    expect(await order(h, ['exp-network', 'exp-signin', 'exp-kanban', 'reference', 'gallery'])).toEqual(['exp-network', 'reference', 'exp-signin'])
  })

  it('prepares the next page first, then the next section, the one before, and what is two away', async () => {
    // On Components: the group after Foundations, Reference (the next section), Docs (the one
    // before), then the group two away.
    const h = mountShell()
    h.showPage('Components')
    expect(await order(h, ['reference', 'gallery-layout', 'gallery-type', 'docs'])).toEqual(['gallery-layout', 'reference', 'docs', 'gallery-type'])
  })
})

describe('intent preloading of what a control opens (sem:OpenPreview, #434)', () => {
  const toolsButton = (doc: Document) => [...doc.querySelectorAll('[data-sem-c=toggle]')].find((b) => b.textContent!.includes('Tools'))!
  const inspectorBuilt = (h: ReturnType<typeof mountSite>) => h.screen.index.rootOf(UI + 'inspector') !== undefined

  it('evaluates the Tools window when its toggle is pointed at, so the click only opens it', async () => {
    const { attachIntent } = await import('../src/intent.ts')
    // Without it, the first open evaluates the window's tools.
    const cold = mountSite()
    let before = cold.screen.engine.stats.ruleRuns
    cold.fire(toolsButton(cold.document), 'click')
    const coldRuns = cold.screen.engine.stats.ruleRuns - before
    expect(inspectorBuilt(cold)).toBe(true)

    const h = mountSite()
    attachIntent(h.runtime, h.shell, { idle: (run) => run(1_000), flush: () => h.shell.flush() })
    expect(inspectorBuilt(h)).toBe(false)
    h.fire(toolsButton(h.document), 'pointerover')
    // Built ahead of the click; only the shown tab (the Query tab's workbench stays parked).
    expect(inspectorBuilt(h)).toBe(true)
    expect(h.screen.index.rootOf(UI + 'workbench')).toBeUndefined()
    expect(h.document.querySelector('[data-sem-c=query-view]')).toBeNull()
    before = h.screen.engine.stats.ruleRuns
    h.fire(toolsButton(h.document), 'click')
    const runs = h.screen.engine.stats.ruleRuns - before
    expect(h.document.querySelector('[data-sem-c=query-view]')!.closest('[hidden]')).toBeNull()
    expect(runs).toBeLessThan(coldRuns / 5)
  })

  it('anticipates the Tools window in idle time; while it is closed a hover changes nothing, and a later click costs no more', async () => {
    const { anticipate } = await import('../src/intent.ts')
    // The site as it is, and without the toggle's sem:anticipates.
    const site = (anticipating: boolean) => {
      const h = mountSite('wat')
      const f = h.store.factory
      if (!anticipating) for (const q of h.store.match(f.namedNode(UI + 'toolsToggle'), f.namedNode(SEM.anticipates), null)) h.store.delete(q)
      const steps: ((budgetMs: number) => void)[] = []
      anticipate(h.runtime, { idle: (run) => void steps.push(run), flush: () => h.shell.flush() })
      const idle = () => {
        while (steps.length) steps.shift()!(1_000)
      }
      idle()
      // What the input costs (not what idle time prepares after it).
      const runs = (act: () => void) => {
        const before = h.screen.engine.stats.ruleRuns
        act()
        const n = h.screen.engine.stats.ruleRuns - before
        idle()
        return n
      }
      const nav = (name: string) => [...h.document.querySelectorAll('[data-sem-c=app-bar] button')].find((b) => b.textContent!.trim() === name)!
      // (Each page shown once.)
      runs(() => h.fire(nav('Docs'), 'click'))
      runs(() => h.fire(nav('Home'), 'click'))
      return {
        h,
        built: inspectorBuilt(h),
        hover: runs(() => h.fire(toolsButton(h.document), 'mouseover')),
        click: runs(() => h.fire(nav('Docs'), 'click')),
        open: runs(() => h.fire(toolsButton(h.document), 'click')),
      }
    }
    const without = site(false)
    const anticipated = site(true)
    expect(without.built).toBe(false)
    expect(anticipated.built).toBe(true)
    // A hover over the toggle (as before any click) leaves the closed inspector as it was prepared.
    expect(anticipated.hover).toBe(0)
    expect(anticipated.click).toBe(without.click)
    expect(anticipated.open).toBeLessThan(without.open / 4)
    expect(anticipated.h.document.querySelector('[data-sem-c=query-view]')!.closest('[hidden]')).toBeNull()
  })

  it('prepares the tab next to the shown one while the window is open, and no longer keeps it once closed', async () => {
    const { anticipate } = await import('../src/intent.ts')
    const h = mountSite('wat')
    const steps: ((budgetMs: number) => void)[] = []
    anticipate(h.runtime, { idle: (run) => void steps.push(run), flush: () => h.shell.flush() })
    const idle = () => {
      while (steps.length) steps.shift()!(1_000)
    }
    idle()
    const workbench = () => h.screen.index.rootOf(UI + 'workbench') !== undefined
    const kept = () => (h.runtime as unknown as { anticipated: Set<string> }).anticipated.has(UI + 'workbench')
    // Closed, the tabs are not shown: the Query tab's workbench stays parked.
    expect(workbench()).toBe(false)
    h.fire(toolsButton(h.document), 'click')
    expect(workbench()).toBe(false)
    idle()
    // Open: ui:views anticipates near its choice, so the next tab is prepared, maintained views and all.
    expect(workbench()).toBe(true)
    expect(kept()).toBe(true)
    const tab = (name: string) => [...h.document.querySelectorAll('[role=tab]')].find((t) => t.textContent === name)!
    // Reaching for the tab (a hover over the Tools window itself inspects nothing) and clicking it.
    const before = h.screen.engine.stats.ruleRuns
    h.fire(tab('Query'), 'mouseover')
    h.fire(tab('Query'), 'click')
    expect(h.screen.engine.stats.ruleRuns - before).toBeLessThan(40)
    h.fire(tab('Inspector'), 'click')
    idle()
    // Closed again: no longer kept, so its views stop being maintained.
    h.fire(toolsButton(h.document), 'click')
    idle()
    expect(kept()).toBe(false)
  })
})

describe('bounded warming steps (#421)', () => {
  it('prepares what is pointed at in steps of about their budget, leaving no component half evaluated', async () => {
    const { attachIntent } = await import('../src/intent.ts')
    const { document, fire, runtime, screen, shell, showPage } = mountShell()
    // Idle time a step at a time, each with a budget of a millisecond.
    const steps: ((budgetMs: number) => void)[] = []
    attachIntent(runtime, shell, { idle: (run) => void steps.push(run), flush: () => shell.flush() })
    showPage('Components')
    const nav = (name: string) => [...document.querySelectorAll('[data-sem-c=nav-list] button')].find((b) => b.textContent!.trim() === name)!
    const start = screen.engine.stats.ruleRuns
    fire(nav('Data'), 'pointerover')
    let most = 0
    let n = 0
    while (steps.length) {
      const before = screen.engine.stats.ruleRuns
      // (Each step builds what it evaluated, hidden: an ambiguous order there would throw.)
      steps.shift()!(1)
      most = Math.max(most, screen.engine.stats.ruleRuns - before)
      n++
    }
    const total = screen.engine.stats.ruleRuns - start
    // Many short steps, not one that evaluates the whole page.
    expect(n).toBeGreaterThan(4)
    expect(most).toBeLessThan(total / 4)
    // Built ahead of the click and set aside, out of the document (c:caseRetention).
    expect(document.querySelector('[data-sem-c=table]')).toBeNull()
    expect(toHTML(screen.index, UI + 'gallery-data')).toContain('data-sem-c="table"')
    const before = screen.engine.stats.ruleRuns
    fire(nav('Data'), 'click')
    expect(document.querySelector('[data-sem-c=table]')!.closest('[hidden]')).toBeNull()
    expect(screen.engine.stats.ruleRuns - before).toBeLessThan(40)
  })
})

describe('anticipation (sem:anticipates)', () => {
  it('prepares what each section would show in idle time, and only that, so a first click costs a switch', async () => {
    const { anticipate } = await import('../src/intent.ts')
    const button = (doc: Document, name: string) => [...doc.querySelectorAll('[data-sem-c=app-bar] button')].find((b) => b.textContent!.trim() === name)!
    const headings = (doc: Document) => [...doc.querySelectorAll('h1, h2')].map((h) => h.textContent!.trim())
    // What the docs page holds, rendered whether or not it is in the document (a hidden case's content is set aside).
    const built = (shell: ReturnType<typeof mountShell>) => headings(parseHTML(`<!doctype html><html><body>${toHTML(shell.screen.index, 'https://semblance.dev/demo#docs')}</body></html>`).document)
    // Without it, the first click evaluates the page. (From Components: Docs is the section before.)
    const cold = mountShell()
    cold.showPage('Components')
    let before = cold.screen.engine.stats.ruleRuns
    cold.fire(button(cold.document, 'Docs'), 'click')
    const coldRuns = cold.screen.engine.stats.ruleRuns - before
    // With it, the page is there (built, set aside) before the click.
    const h = mountShell()
    h.showPage('Components')
    // Idle time as it comes: after the click, not in it (what is near the docs page it shows then
    // is prepared in idle time too).
    const steps: ((budgetMs: number) => void)[] = []
    anticipate(h.runtime, { idle: (run) => void steps.push(run), flush: () => h.shell.flush() })
    while (steps.length) steps.shift()!(1_000)
    expect(built(h)).toContain('Overview')
    expect(headings(h.document)).not.toContain('Overview')
    // Only the sections next to the one shown (sem:anticipatesNear 1): Home, two away, stays parked.
    expect(toHTML(h.screen.index, 'https://semblance.dev/demo#home')).toBe('')
    // What the click would show, not every page under the section: the other docs pages stay parked.
    expect(toHTML(h.screen.index, 'https://semblance.dev/demo#doc-ru-h')).toBe('')
    before = h.screen.engine.stats.ruleRuns
    h.fire(button(h.document, 'Docs'), 'click')
    expect(h.screen.engine.stats.ruleRuns - before).toBeLessThan(coldRuns / 5)
    const overview = [...h.document.querySelectorAll('h1')].find((x) => x.textContent!.trim() === 'Overview')!
    expect(overview.closest('[hidden]')).toBeNull()
  })

  it('prepares the pages near the current one of a section list, nearest first, and follows the choice (sem:anticipatesNear)', async () => {
    const { anticipate } = await import('../src/intent.ts')
    const h = mountShell()
    h.showPage('Components')
    const steps: ((budgetMs: number) => void)[] = []
    anticipate(h.runtime, { idle: (run) => void steps.push(run), flush: () => h.shell.flush() })
    const built = (group: string) => h.screen.index.rootOf(UI + 'gallery-' + group) !== undefined
    const groups = ['layout', 'type', 'actions', 'inputs', 'feedback', 'data', 'navigation', 'overlays', 'disclosure']
    const order: string[] = []
    const idle = () => {
      while (steps.length) {
        steps.shift()!(1_000)
        for (const g of groups) if (built(g) && !order.includes(g)) order.push(g)
      }
    }
    idle()
    // ui:galleryNav reaches two places from Foundations, the nearest first; Actions, three away, stays parked.
    expect(order).toEqual(['layout', 'type'])
    // So does the section next to Components (ui:nav anticipates the sections next to the one shown)...
    expect(h.screen.index.rootOf(UI + 'reference')).toBeDefined()
    // ...but not what a hidden section's own list is near: the docs pages after the first.
    expect(toHTML(h.screen.index, UI + 'doc-ru-h')).toBe('')
    // A first click on a near page costs a switch.
    const nav = (name: string) => [...h.document.querySelectorAll('[data-sem-c=nav-list] button')].find((b) => b.textContent!.trim() === name)!
    const before = h.screen.engine.stats.ruleRuns
    h.fire(nav('Type'), 'click')
    expect(h.screen.engine.stats.ruleRuns - before).toBeLessThan(60)
    // It follows the choice: what is near Type now is prepared (Feedback, three away, is not).
    idle()
    expect(order).toEqual(['layout', 'type', 'actions', 'inputs'])
    expect(built('feedback')).toBe(false)
  })
})
