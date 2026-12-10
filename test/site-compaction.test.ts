import type { Quad } from '@rdfjs/types'
import { describe, expect, it } from 'vitest'
import type { EngineStore } from '../rdf-engine/host/store.ts'
import type { StoreCompaction } from '../src/store/types.ts'
import { termKey } from '../src/rdf.ts'
import { mountSite } from './harness.ts'
import { type Page, sitePages } from './site-clicks.ts'

const UI = 'https://semblance.dev/demo#'
const PAGE = '#app > [data-sem-c=stack] > [data-sem-c=switch] > :not([hidden])'
const MiB = (n: number) => (n / 2 ** 20).toFixed(0) + ' MiB'
/**
 * The slice idle time gives compaction here, and what a slice overruns it by: the last chunk it
 * started (1024 quads) with any garbage collection it met (measured 0.1-3.3 ms) and, in a slice
 * where the new instance's memory grows (WAT grows by half of it, 150 to 337 MiB in one step near
 * the end of the copy), that growth (measured up to 13 ms). The bounds leave room for a busy machine.
 * A slice is timed by its thread's CPU time where Node reports it (process.threadCpuUsage): the work
 * it does, not the time a loaded machine left the test waiting (one slice of 117 ms on the wall
 * clock in a full suite, 8.3 ms alone; #670).
 *
 * The thread's CPU time still holds what the VM does on that thread meanwhile. On a loaded machine
 * (two of these runs side by side) one or two of the 40 to 60 slices take 20 to 80 ms of it: a major
 * collection of the 1.4 GiB heap inside the slice (70 to 115 ms by V8's own count), or a pause no
 * statement of the slice accounts for (each step timed: the pause lands on whichever call comes
 * first at that moment, and moves when that call is warmed or split off; #694). So a few slices may
 * pass their bound, up to PAUSES of them and none past PAUSE_CAP: an overrun of the slice's own
 * work is in every slice it reaches, a pause in one.
 */
const BUDGET = 8
const CHUNK_OVERRUN = 6
const GROWTH_OVERRUN = 20
const PAUSES = 3
const PAUSE_CAP = 150
/** The main thread's CPU time in ms (Node 23.9 and later), else the wall clock. */
const threadMs: () => number = typeof (process as { threadCpuUsage?: unknown }).threadCpuUsage === 'function'
  ? () => {
      const u = (process as unknown as { threadCpuUsage(): { user: number; system: number } }).threadCpuUsage()
      return (u.user + u.system) / 1000
    }
  : () => performance.now()

/**
 * A visit of every page of the site grows the engine's WebAssembly memory to its high-water mark,
 * and it stays there however much of that state goes (#530). Compaction copies the store into a
 * fresh instance: the memory falls to what live state needs, the graph is the same, and the site
 * goes on rendering as it did. Idle time copies a slice at a time, and what changes between the
 * slices reaches the copy.
 */
describe('the site after a visit of every page, compacted', () => {
  it('holds the same graph in less memory and renders the same', () => {
    const site = mountSite('wat')
    const { document, shell, runtime } = site
    const store = site.store as EngineStore
    const f = store.factory
    const app = f.namedNode(UI + 'app')
    const set = (p: string, o: string) => runtime.apply({ remove: store.match(app, f.namedNode(UI + p), null), add: [f.quad(app, f.namedNode(UI + p), f.namedNode(o))] })
    const show = ({ page, dimension, value }: Page) => {
      if (dimension && value) set(dimension, value)
      set('page', UI + page)
      shell.flush()
      return document.querySelector(PAGE)?.innerHTML ?? ''
    }
    const fresh = store.memoryBytes()
    const pages = Object.values(sitePages()).flat()
    expect(pages.length).toBeGreaterThan(40)
    for (const p of pages) show(p)
    // Pages whose rendering does not change with time: as shown before and after compaction.
    const again = [{ page: 'Reference' }, sitePages().docs[0]!, sitePages().components[0]!]
    const before = again.map(show)
    show({ page: 'Home' })
    const graph = () => store.match(null, null, null, null).map((q) => [q.subject, q.predicate, q.object, q.graph].map(termKey).join(' ')).sort()
    const visited = store.memoryBytes()
    const live = store.liveBytes()

    // A slice at a time, as idle time compacts, with pages shown between the slices of the first
    // half of the copy: what they change goes into the journal, and from there into the copy.
    const slices: { ms: number; wall: number; grew: boolean }[] = []
    let c: StoreCompaction | undefined
    let shown = 0
    let held: string[] | undefined
    const notes: Quad[] = []
    for (let k = 0; !c; k++) {
      const memory = store.memoryBytes()
      const t = performance.now()
      const cpu = threadMs()
      c = store.compactStep(BUDGET)
      slices.push({ ms: threadMs() - cpu, wall: performance.now() - t, grew: !c && store.memoryBytes() > memory })
      const now = store.compacting()
      if (!now) continue
      if (now.copied < now.quads / 2) {
        if (k % 4 === 3) show(pages[shown++ % pages.length]!)
        // And data of the app's own, some of it removed again.
        if (k % 4 === 1) {
          const batch = Array.from({ length: 200 }, (_, j) => f.quad(f.namedNode(`${UI}note/${k}/${j}`), f.namedNode(UI + 'says'), f.literal(`a note ${k}.${j}`)))
          runtime.apply({ add: batch, remove: notes.splice(0, 100) })
          notes.push(...batch)
        }
      } else if (!held) {
        show({ page: 'Home' })
        held = graph()
      }
    }
    expect(store.abandoned).toBeUndefined()
    expect(shown).toBeGreaterThan(3)
    expect(c.journal).toBeGreaterThan(1000)
    expect(c.after).toBe(store.memoryBytes())
    expect(c.after).toBeLessThan(visited)
    expect(graph()).toEqual(held)
    // Each slice stays within its budget, but for the chunk it started last and the memory growth,
    // and for the VM's pauses on a loaded machine (above).
    const longest = (grew: boolean) => Math.max(0, ...slices.filter((x) => x.grew === grew).map((x) => x.ms))
    const over = slices.filter((x) => x.ms >= BUDGET + (x.grew ? GROWTH_OVERRUN : CHUNK_OVERRUN))
    expect(over.length, `over their bound: ${over.map((x) => x.ms.toFixed(1)).join(', ')} ms`).toBeLessThanOrEqual(PAUSES)
    expect(Math.max(...slices.map((x) => x.ms))).toBeLessThan(PAUSE_CAP)
    expect(again.map(show)).toEqual(before)
    // Interaction goes on: every page again, then the estimate still matches what a fresh copy needs.
    for (const p of pages) show(p)
    const now = store.memoryBytes()
    // The same in one step, for comparison (what pressure at Critical asks for).
    const one = store.compact()!
    expect(one.slices).toBe(1)
    console.log(
      `the site (WAT): ${MiB(fresh)} loaded, ${MiB(visited)} after ${pages.length} pages (live estimate ${MiB(live)});`,
      `compacted to ${MiB(c.after)} (${c.quads} quads, ${c.terms} terms) in ${c.slices} slices of ${BUDGET} ms:`,
      `the longest ${longest(false).toFixed(1)} ms of its thread's time (${longest(true).toFixed(1)} ms where the new memory grew, in ${slices.filter((x) => x.grew).length} slices; ${Math.max(...slices.map((x) => x.wall)).toFixed(1)} ms on the wall clock), the swap ${c.swapMs!.toFixed(1)} ms,`,
      `${c.ms.toFixed(0)} ms of work over ${c.elapsedMs!.toFixed(0)} ms; ${shown} pages shown meanwhile, ${c.journal} changes journaled, replayed in ${c.journalMs!.toFixed(1)} ms;`,
      `${MiB(now)} after visiting every page again; in one step then: ${one.ms.toFixed(0)} ms (${one.quads} quads, to ${MiB(one.after)})`,
    )
    runtime.dispose()
  }, 600_000)
})
