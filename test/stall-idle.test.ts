// An idle page records no stalls and does no work, and a stall it records does not cause the next
// one (#664). On semblance.dev a page in the background logged a "hang" every second: its timers
// were held back by the browser (once a second, then once a minute), and long animation frames
// waited for a rendering the browser did not do; each record patched the page, and the patch was
// blamed for the next.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManualClock } from '../src/behaviour/clock.ts'
import { type FromWorker, HeartbeatWorker, type ToWorker, type Visibility } from '../src/behaviour/heartbeat.ts'
import { entryObservation, StallMonitor } from '../src/behaviour/stall.ts'
import { WD } from '../src/components/stall.ts'
import { NS, PERF_GRAPH } from '../src/ns.ts'
import { mountSite } from './harness.ts'

const UI = 'https://semblance.dev/demo#'

/** A page's visibility the test sets. */
function visibility() {
  let hidden = false
  const fns = new Set<() => void>()
  const v: Visibility & { set(h: boolean): void } = {
    hidden: () => hidden,
    onChange: (fn) => (fns.add(fn), () => fns.delete(fn)),
    set: (h) => {
      hidden = h
      for (const fn of fns) fn()
    },
  }
  return v
}

/** The heartbeat worker, in this thread: messages cross at once, unless the page is blocked (`held`). */
function inThreadWorker() {
  const page = {
    onmessage: null as ((e: { data: FromWorker }) => void) | null,
    postMessage: (m: ToWorker) => worker.receive(m),
    terminate: () => clearInterval(timer),
  }
  let held: FromWorker[] | undefined
  const deliver = (m: FromWorker) => page.onmessage?.({ data: m })
  const worker = new HeartbeatWorker((m) => (held ? held.push(m) : deliver(m)))
  const timer = setInterval(() => worker.tick(Date.now()), worker.intervalMs)
  return {
    page,
    /** The page is busy: nothing reaches it until `unblock()`. */
    block: () => void (held = []),
    unblock: () => {
      const ms = held ?? []
      held = undefined
      for (const m of ms) deliver(m)
    },
  }
}

function idleSite(opts: { worker?: boolean } = {}) {
  const clock = new ManualClock(Date.parse('2026-12-09T09:00:00Z'))
  const h = mountSite('wat', 'sparql', clock)
  let t = 0
  const wd = h.runtime.watchdog
  wd.clock = () => t
  let flushMs = 0
  const flush = () => {
    t += flushMs
    h.shell.flush()
  }
  const vis = visibility()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: clock.t })
  const w = opts.worker ? inThreadWorker() : undefined
  const monitor = new StallMonitor(h.runtime, { watchdog: UI + 'watchdog', bus: h.bus, flush, visibility: vis, worker: w ? () => w.page as never : undefined, defer: (fn) => fn() })
  monitor.attach()
  monitor.observe()
  const f = h.store.factory
  const stalls = () => h.store.match(null, f.namedNode(NS.rdf + 'type'), f.namedNode(WD.Stall), f.namedNode(PERF_GRAPH)).length
  const e = h.screen.engine.stats
  const work = () => ({ ruleRuns: e.ruleRuns, queries: e.queries, fnCalls: e.fnCalls, derived: e.derivedAdded + e.derivedRemoved, views: h.runtime.views.totals.rowsIn, ops: h.shell.ops, size: h.store.match(null, null, null).length })
  /** Time passes for `ms`: the page's timers (and the worker's) fire, the watchdog's clock moves with them. */
  const idle = (ms: number, step = 250) => {
    for (let s = 0; s < ms; s += step) {
      clock.advance(step)
      t += step
      vi.advanceTimersByTime(step)
    }
  }
  /** The page's timers are held back: they fire `every` ms, though they asked for 250. */
  const throttled = (ms: number, every: number) => {
    for (let s = 0; s < ms; s += every) {
      clock.advance(every)
      t += every
      vi.setSystemTime(Date.now() + every - 250)
      vi.advanceTimersByTime(250)
    }
  }
  return { ...h, monitor, wd, vis, w, stalls, work, idle, throttled, slowFlush: (ms: number) => (flushMs = ms), at: () => t, advance: (ms: number) => (t += ms) }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('an idle page (#664)', () => {
  it('records no stall and does no work per tick, shown, hidden with its timers held back, and shown again', () => {
    const s = idleSite()
    s.idle(1000)
    const before = s.work()
    // A minute shown.
    s.idle(60_000)
    expect(s.stalls()).toBe(0)
    expect(s.work()).toEqual(before)
    // Hidden: the browser fires its timers once a second, then once a minute.
    s.vis.set(true)
    s.throttled(60_000, 1000)
    s.throttled(5 * 60_000, 60_000)
    expect(s.stalls()).toBe(0)
    // Shown again.
    s.vis.set(false)
    s.idle(30_000)
    expect(s.stalls()).toBe(0)
    expect(s.work()).toEqual(before)
  })

  it('with the heartbeat worker: timers held back are no hang; a page that does not answer is', () => {
    const s = idleSite({ worker: true })
    s.idle(1000)
    const before = s.work()
    s.idle(60_000)
    // The worker's questions are answered at once, though the page's timers are held back.
    s.throttled(60_000, 1000)
    expect(s.stalls()).toBe(0)
    expect(s.work()).toEqual(before)
    // The page is busy for 3 s: the question waits, and the hang is logged once it answers.
    s.w!.block()
    s.idle(3000)
    s.w!.unblock()
    expect(s.stalls()).toBe(1)
  })
})

describe('an observed stall (#664)', () => {
  it('does not cause the next one: writing, announcing and patching the record are the monitor\'s own work', () => {
    const s = idleSite()
    s.idle(1000)
    // Patching the page after a record takes a second (the Stalls table, the status bar).
    s.slowFlush(1000)
    const start = s.at()
    s.advance(800)
    s.monitor.observed({ detector: WD.LongFrame, start, duration: 800 })
    expect(s.stalls()).toBe(1)
    // The heartbeat and the frame observer see that second, as they would any other.
    const flushed = { start: s.at() - 1000, duration: 1000 }
    s.monitor.observed({ detector: WD.Heartbeat, ...flushed })
    s.monitor.observed({ detector: WD.LongFrame, ...flushed })
    expect(s.stalls()).toBe(1)
    s.idle(10_000)
    expect(s.stalls()).toBe(1)
  })

  it('a long frame counts the time it blocked the page, not the time it waited to be rendered', () => {
    const frame = (duration: number, blockingDuration?: number) => ({ name: '', entryType: 'long-animation-frame', startTime: 100, duration, blockingDuration, toJSON: () => ({}) })
    // An idle page out of view: its frame waits a second for a rendering, and blocks nothing.
    expect(entryObservation(frame(1000, 0), 'long-animation-frame', 500)).toBeUndefined()
    expect(entryObservation(frame(1000, 700), 'long-animation-frame', 500)).toMatchObject({ detector: WD.LongFrame, start: 100, duration: 700 })
    // Where blockingDuration is not reported, the duration is all there is.
    expect(entryObservation(frame(600), 'long-animation-frame', 500)).toMatchObject({ duration: 600 })
    expect(entryObservation({ ...frame(600), entryType: 'longtask' }, 'longtask', 500)).toMatchObject({ detector: WD.LongTask, duration: 600 })
  })
})
