// The cost harness (ground rule 6, AGENTS.md): an interaction costs what it changes, not the size of
// the app or the length of its history. Interactions are measured in work counters, not time, on
// every store the site runs on: Semblance's WASM engine (the default), its Rust build and Oxigraph.
import type { GraphStore } from '../src/store/types.ts'
import type { StoreKind } from '../src/node/load.ts'
import { todoOps } from '../src/examples/todo.ts'
import { mountShell } from './harness.ts'

const UI = 'https://semblance.dev/demo#'

/** The stores constant cost is checked on: the default first. */
export const COST_STORES = ['wat', 'rust', 'oxigraph'] as const satisfies readonly StoreKind[]

/** What a store was asked, counted by wrapping its read and evaluation paths. */
export interface StoreCounters {
  /** Quads read by `match` and `matchBatch` (the engines' batched read, #248). */
  read: number
  /** Calls that read: each `match`, and each pattern of a `matchBatch`. */
  reads: number
  /** Rows of `select`, and quads of `construct` and `constructFor` (the engines' prepared rule evaluation). */
  sparqlRows: number
  /** Queries evaluated: each `select` and `construct`, and each value a `constructFor` binds. */
  queries: number
}

/**
 * Count what `store` is asked from now on. The wrappers are own properties of the store, so every
 * caller that looks the method up when it calls (the engine, views, reactions) is counted.
 */
export function countStore(store: GraphStore): StoreCounters {
  const counters: StoreCounters = { read: 0, reads: 0, sparqlRows: 0, queries: 0 }
  const { match, matchBatch, select, construct, constructFor } = store
  store.match = (...args) => {
    const quads = match.apply(store, args)
    counters.reads++
    counters.read += quads.length
    return quads
  }
  if (matchBatch)
    store.matchBatch = (patterns) => {
      const found = matchBatch.call(store, patterns)
      counters.reads += patterns.length
      for (const quads of found) counters.read += quads.length
      return found
    }
  store.select = (...args) => {
    const rows = select.apply(store, args)
    counters.queries++
    counters.sparqlRows += rows.length
    return rows
  }
  store.construct = (...args) => {
    const quads = construct.apply(store, args)
    counters.queries++
    counters.sparqlRows += quads.length
    return quads
  }
  if (constructFor)
    store.constructFor = (query, variable, values, graphs) => {
      const quads = constructFor.call(store, query, variable, values, graphs)
      counters.queries += values.length
      counters.sparqlRows += quads.length
      return quads
    }
  return counters
}

export type Cost = Record<string, number>

/**
 * The work counters of one projection over `store` (counted from now on): rule runs and what they
 * wrote, what the store was asked, DOM operations, and the maintained views' rows and state.
 * `measure(action)` is what the action cost.
 */
export function meter(
  store: GraphStore,
  projection: { engine: { stats: { ruleRuns: number; derivedAdded: number; derivedRemoved: number } } },
  renderer: { ops: number },
  runtime: { views: { totals: { rowsIn: number; state: number } } },
) {
  const counters = countStore(store)
  const snapshot = (): Cost => ({
    ruleRuns: projection.engine.stats.ruleRuns,
    written: projection.engine.stats.derivedAdded + projection.engine.stats.derivedRemoved,
    read: counters.read,
    reads: counters.reads,
    sparqlRows: counters.sparqlRows,
    queries: counters.queries,
    domOps: renderer.ops,
    // Maintained views (docs/IVM.md): rows their operators processed, and the state they hold.
    viewRows: runtime.views.totals.rowsIn,
    viewState: runtime.views.totals.state,
  })
  const measure = (action: () => void): Cost => {
    const a = snapshot()
    action()
    const b = snapshot()
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v - a[k]!]))
  }
  return { counters, measure }
}

/**
 * The demo's whole interface on `kind`, with the todo example and the tools open, driven through
 * events, its store counted. `measure(action)` is what the action cost; `interactions` are the
 * shell's own (the todo list, the tools, the theme); `grow` adds items to the todo list and
 * `events` adds to the history.
 */
export function costHarness(kind: StoreKind = 'wat', prefer: 'sparql' | 'function' = 'sparql') {
  const shell = mountShell(5, kind, prefer)
  const { document, window, store, screen, fire } = shell
  const { counters, measure } = meter(store, screen, shell.shell, shell.runtime)

  const $ = (selector: string) => document.querySelector(selector) as HTMLElement
  const button = (text: string) => {
    const all = [...document.querySelectorAll('button, [role=tab]')]
    return (all.find((b) => b.textContent!.trim() === text) ?? all.find((b) => b.textContent!.trim().endsWith(text))) as HTMLElement
  }
  let hovered = 0
  let moved = 0
  const field = () => $('[data-sem-c=text-field] input') as HTMLInputElement
  /** A key pressed on `target` (modifiers as KeyboardEvent has them), then the frame. */
  const key = (k: string, mods: object, target: EventTarget) => {
    const e = new window.Event('keydown', { bubbles: true, cancelable: true })
    Object.assign(e, { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })
    target.dispatchEvent(e)
    shell.shell.flush()
  }
  const type = (value: string) => {
    field().value = value
    fire(field(), 'input')
  }

  const interactions: Record<string, () => void> = {
    toggle: () => {
      const box = $('[data-sem-c=list-item] input') as HTMLInputElement
      box.checked = !box.checked
      fire(box, 'change')
    },
    type: () => type(field().value === 'a' ? 'b' : 'a'),
    hover: () => fire(document.querySelectorAll('[data-sem-c=list-item] label')[hovered++ % 2]!, 'mouseover'),
    density: () => fire(button('Toggle density'), 'click'),
    theme: () => {
      fire(button('Night'), 'click')
      fire(button('Match'), 'click')
    },
    tabs: () => {
      fire(button('Change log'), 'click')
      fire(button('Inspector'), 'click')
    },
    page: () => {
      fire(button('Docs'), 'click')
      fire(button('Examples'), 'click')
    },
    flip: () => {
      fire($('[data-sem-c=flippable] .sem-flip'), 'click')
      fire($('[data-sem-c=flippable] .sem-flip'), 'click')
    },
    move: () => {
      // The Activity window (the tools are a window too, docked).
      const activity = [...document.querySelectorAll('[data-sem-c=window]')].find((w) => w.querySelector('.sem-window-bar strong')!.textContent === 'Activity')!
      activity.querySelector('.sem-window-bar')!.dispatchEvent(new window.CustomEvent('sem-move', { bubbles: true, detail: { x: 100 + (moved++ % 2) * 50, y: 120 } }))
    },
    add: () => {
      type('another')
      fire(button('Add'), 'click')
    },
    // The command palette: opened with its key, searched (it lists every command, shortcut and
    // place, none of which grow with the list or the log), closed with Escape.
    palette: () => {
      key('k', { ctrlKey: true }, document.body)
      const search = $('[data-sem-c=command-palette] input') as HTMLInputElement
      search.value = 'in'
      fire(search, 'input')
      shell.shell.flush()
      key('ArrowDown', {}, search)
      key('Escape', {}, search)
    },
  }

  /** `n` more events in the history (typing in the todo field). */
  const events = (n: number) => {
    for (let i = 0; i < n; i++) type('x'.repeat((i % 7) + 1))
  }
  /** `items` more items in the todo list. */
  const grow = (items: number) => {
    const ops = todoOps(store)
    const base = 10_000 + store.match(null, null, null).length
    const more = Array.from({ length: items }, (_, i) => ops.addItem(`more-${base}-${i}`, `More ${i}`, base + i))
    shell.runtime.apply({ remove: [], add: more.flatMap((d) => d.add) })
    shell.shell.flush()
  }
  // Places, shown by writing the app's state (not measured), and their parts.
  const f = store.factory
  const setApp = (p: string, o: string) => {
    const app = f.namedNode(UI + 'app')
    shell.runtime.apply({ remove: store.match(app, f.namedNode(UI + p), null), add: [f.quad(app, f.namedNode(UI + p), f.namedNode(UI + o))] })
    shell.shell.flush()
  }
  /** An example (ui:ExKanban, as its local name) on the Examples page. */
  const showExample = (example: string) => {
    setApp('page', 'Examples')
    setApp('example', example)
  }
  /** A gallery group (GroupData) on the Components page. */
  const showGroup = (group: string) => {
    setApp('page', 'Components')
    setApp('galleryGroup', group)
  }
  const visible = (el: Element | null | undefined) => !!el && !el.closest('[hidden]')
  /** The DOM node of a minted node of the demo (`ov-dialog/~root`). */
  const node = (local: string) => shell.shell.nodeOf(UI + local) as HTMLElement
  const root = (local: string) => node(local + '/~root')
  const click = (el: Element) => {
    fire(el, 'click')
    shell.shell.flush()
  }
  return { ...shell, counters, interactions, measure, events, grow, key, type, button, $, setApp, showExample, showGroup, visible, node, root, click }
}

export type CostHarness = ReturnType<typeof costHarness>

/**
 * An interaction: an action measured, or one with the place it happens shown first (`show`, not
 * measured: a page, an example, a gallery group). An action should leave things as it found them
 * (open and close, move and move back), so its rounds measure the same work.
 */
export type Interaction = (() => void) | { show: () => void; act: () => void }

/**
 * Each interaction shown, measured (after a round of them all, and warmed twice: lazily built parts,
 * back sides and the catch-up of parked views, are built once), then again after `grow`; what grew, as `name.counter: before -> after`.
 * Content differs slightly between the rounds (other values, other text lengths), so a counter may
 * move by 10% and 8; growth in proportion to what `grow` added is far outside that. An action that
 * changed nothing in its first round is listed too (`name: did nothing`).
 */
export function grownCost(interactions: Record<string, Interaction>, measure: (action: () => void) => Cost, grow: () => void): string[] {
  // An action that throws says which interaction it was.
  const named = (name: string, f: () => void) => () => {
    try {
      f()
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`, { cause: e })
    }
  }
  const parts = (i: Interaction, name: string) => {
    const { show, act } = typeof i === 'function' ? { show: undefined, act: i } : i
    return { show: show && named(name, show), act: named(name, act) }
  }
  const run = () =>
    Object.fromEntries(
      Object.entries(interactions).map(([name, i]) => {
        const { show, act } = parts(i, name)
        show?.()
        act()
        act()
        return [name, measure(act)] as const
      }),
    )
  // A round of them all first: one interaction shows what another then keeps up to date (a tab
  // opened once is maintained after), so both measured rounds start from the same state.
  for (const [name, i] of Object.entries(interactions)) {
    const { show, act } = parts(i, name)
    show?.()
    act()
  }
  const before = run()
  // An action that changed nothing measures nothing: it is a broken case, not a constant one.
  const idle = Object.entries(before).filter(([, c]) => c.ruleRuns! + c.written! + c.domOps! === 0).map(([name]) => `${name}: did nothing`)
  grow()
  const after = run()
  return idle.concat(Object.entries(after).flatMap(([name, cost]) =>
    Object.entries(cost)
      .filter(([k, v]) => v > before[name]![k]! * 1.1 + 8)
      .map(([k, v]) => `${name}.${k}: ${before[name]![k]} -> ${v}`),
  ))
}
