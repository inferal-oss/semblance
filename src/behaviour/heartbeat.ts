// The heartbeat (ontology/layers/watchdog.ttl, sem:heartbeat and sem:hangAfter). A Web Worker asks
// the page every 250 ms whether it answers (a message, which the page answers at once when it is
// free), and the engine tells it, from inside a long turn, which rule and focus it is on. The worker
// cannot interrupt the page, and nothing can render while the page is blocked; but it notices a
// question left unanswered, and once the answer comes it reports the hang: when it started, how long
// it lasted, and what the page last said it was doing. A hang that never ends is still known to the
// worker (and in its last message, if the page ever answers).
//
// What it measures is how long the page takes to answer, not the gaps between the page's own timers:
// a browser holds back the timers of a page in the background (once a second, then once a minute),
// and an idle page whose timers are held back is not hung (#664). A page that is hidden is not
// watched at all (no one waits for it to answer), and a gap in the worker's own timer (the machine
// slept, the browser froze the page and its worker) is no one's hang.
//
// HeartbeatWatch is the worker's logic, on an injected clock (tests use a fake one); the worker
// (heartbeat.worker.ts) runs it on a timer; Heartbeat is the page's side.

/** What the page says with a beat: what it is doing (cheap: the watchdog's published rule and focus). */
export interface Beat {
  /** Milliseconds since the epoch. */
  at: number
  rule?: string
  focus?: string
}

/** A hang the worker noticed: a question the page did not answer for longer than the threshold. */
export interface Hang {
  /** When the unanswered question was asked, and when the answer came (epoch ms). */
  start: number
  end: number
  /** What the page last said it was doing. */
  last: Beat
}

/**
 * The worker's logic: questions out, answers in, hangs out. `ask(now)` and `check(now)` run on the
 * worker's own timer; an answer (`beat`) to a question older than `hangAfter` ends a hang.
 */
export class HeartbeatWatch {
  /** What the page last said it was doing (an answer, or a pulse from inside a long turn). */
  private last?: Beat
  /** When the oldest question the page has not answered yet was asked. */
  private asked?: number
  /** The hang in progress: noticed by check() while the page does not answer. */
  private open?: { start: number; last: Beat }
  /** When the worker's own timer last ran. */
  private checked?: number
  /** The page is hidden: not watched. */
  hidden = false

  constructor(public hangAfter = 2000) {}

  /** Ask the page whether it answers. Returns false when a question is still unanswered (or the page is hidden): nothing to send. */
  ask(now: number): boolean {
    if (this.hidden || this.asked !== undefined) return false
    this.asked = now
    return true
  }

  /** The page answered. Returns the hang it ends, if the question waited too long. */
  beat(b: Beat): Hang | undefined {
    const asked = this.asked
    const last = this.last ?? b
    this.last = b
    this.asked = undefined
    const open = this.open
    this.open = undefined
    if (open) return { start: open.start, end: b.at, last: open.last }
    if (asked !== undefined && b.at - asked > this.hangAfter) return { start: asked, end: b.at, last }
    return undefined
  }

  /** What the page is doing, from inside a long turn: news, not an answer (the page is still busy). */
  pulse(b: Beat): void {
    this.last = b
  }

  /** The page was hidden or shown: a hidden page is not watched, and a shown one starts afresh. */
  visibility(hidden: boolean): void {
    this.hidden = hidden
    this.asked = undefined
    this.open = undefined
  }

  /** The worker's timer: whether a hang is in progress now (a question waited too long). */
  check(now: number): { start: number; last: Beat } | undefined {
    // The worker's own timer did not run either: the machine slept, or the browser froze the page
    // and its worker. That is no one's hang; the question is asked again.
    if (this.checked !== undefined && now - this.checked > this.hangAfter) this.asked = undefined
    this.checked = now
    if (!this.open && this.asked !== undefined && now - this.asked > this.hangAfter) this.open = { start: this.asked, last: this.last ?? { at: this.asked } }
    return this.open
  }
}

/** Messages between the page and the worker. */
export type ToWorker =
  | { kind: 'config'; hangAfter: number; intervalMs: number }
  /** An answer to the worker's question, with what the page is doing. */
  | { kind: 'beat'; beat: Beat }
  /** From inside a long turn: what is being evaluated now. */
  | { kind: 'pulse'; beat: Beat }
  | { kind: 'visibility'; hidden: boolean }
export type FromWorker = { kind: 'ping' } | { kind: 'hang'; hang: Hang }

/**
 * The worker's side (heartbeat.worker.ts runs it on its own timer): asks on every tick, hears the
 * answers, pulses and visibility, and posts the hangs.
 */
export class HeartbeatWorker {
  readonly watch = new HeartbeatWatch()
  intervalMs = 250

  constructor(private readonly post: (m: FromWorker) => void) {}

  receive(m: ToWorker): void {
    if (m.kind === 'config') (this.watch.hangAfter = m.hangAfter), (this.intervalMs = m.intervalMs)
    else if (m.kind === 'beat') {
      const hang = this.watch.beat(m.beat)
      if (hang) this.post({ kind: 'hang', hang })
    } else if (m.kind === 'pulse') this.watch.pulse(m.beat)
    else if (m.kind === 'visibility') this.watch.visibility(m.hidden)
  }

  /** The worker's timer. */
  tick(now: number): void {
    this.watch.check(now)
    if (this.watch.ask(now)) this.post({ kind: 'ping' })
  }
}

/** Whether the page is hidden, and when that changes (document.visibilityState in a browser). */
export interface Visibility {
  hidden(): boolean
  onChange(fn: () => void): () => void
}

/** The document's visibility, where there is a document. */
export function documentVisibility(): Visibility | undefined {
  const doc = (globalThis as { document?: Document }).document
  if (!doc || typeof doc.addEventListener !== 'function') return undefined
  return {
    hidden: () => doc.visibilityState === 'hidden',
    onChange: (fn) => {
      doc.addEventListener('visibilitychange', fn)
      return () => doc.removeEventListener('visibilitychange', fn)
    },
  }
}

/**
 * The page's side: answers the worker's questions, tells it what a long turn is doing and when the
 * page is hidden, and passes on the hangs it reports. Without Worker support it watches its own
 * timer's lateness while the page is shown, which notices the same hangs once they are over.
 */
export class Heartbeat {
  private worker?: { postMessage(m: ToWorker): void; terminate(): void; onmessage: ((e: { data: FromWorker }) => void) | null }
  private timer?: ReturnType<typeof setInterval>
  private local?: HeartbeatWatch
  private unwatch?: () => void

  constructor(
    private readonly opts: {
      intervalMs?: number
      hangAfter?: number
      onHang: (hang: Hang) => void
      /** Makes the worker (none: the page watches its own timer). */
      worker?: () => Heartbeat['worker']
      now?: () => number
      /** What the page is doing now (the watchdog's published rule and focus). */
      doing?: () => { rule?: string; focus?: string }
      /** Whether the page is hidden (the document's, by default). */
      visibility?: Visibility
    },
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  start(): () => void {
    const hangAfter = this.opts.hangAfter ?? 2000
    const intervalMs = this.opts.intervalMs ?? 250
    const visibility = this.opts.visibility ?? documentVisibility()
    try {
      this.worker = this.opts.worker?.()
    } catch {
      this.worker = undefined
    }
    const worker = this.worker
    if (worker) {
      worker.onmessage = (e) => {
        if (e.data.kind === 'ping') worker.postMessage({ kind: 'beat', beat: { at: this.now(), ...this.opts.doing?.() } })
        else if (e.data.kind === 'hang') this.opts.onHang(e.data.hang)
      }
      worker.postMessage({ kind: 'config', hangAfter, intervalMs })
      if (visibility) {
        const tell = () => worker.postMessage({ kind: 'visibility', hidden: visibility.hidden() })
        tell()
        this.unwatch = visibility.onChange(tell)
      }
      return () => this.stop()
    }
    // No worker: the page's own timer, late by as long as the page was busy (while it is shown).
    const local = (this.local = new HeartbeatWatch(hangAfter))
    if (visibility) {
      local.visibility(visibility.hidden())
      this.unwatch = visibility.onChange(() => local.visibility(visibility.hidden()))
    }
    this.timer = setInterval(() => {
      const now = this.now()
      const hang = local.beat({ at: now, ...this.opts.doing?.() })
      if (hang) this.opts.onHang(hang)
      local.ask(now)
    }, intervalMs)
    return () => this.stop()
  }

  /** From inside a long turn (the watchdog's pulse): what is being evaluated now. */
  pulse(rule?: string, focus?: string): void {
    const b = { at: this.now(), rule, focus }
    this.worker?.postMessage({ kind: 'pulse', beat: b })
    this.local?.pulse(b)
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.unwatch?.()
    this.unwatch = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.local = undefined
  }
}
