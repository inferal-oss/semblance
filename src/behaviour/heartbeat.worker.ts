// The heartbeat worker (src/behaviour/heartbeat.ts, HeartbeatWorker): it asks the page whether it
// answers and reports a hang once the answer comes. It checks on its own timer, so a hang in
// progress is known here even while the page cannot run anything.
import { HeartbeatWorker, type FromWorker, type ToWorker } from './heartbeat.ts'

const worker = new HeartbeatWorker((m: FromWorker) => (self as unknown as { postMessage(m: FromWorker): void }).postMessage(m))
let timer: ReturnType<typeof setInterval> | undefined

function every(ms: number) {
  if (timer !== undefined) clearInterval(timer)
  timer = setInterval(() => worker.tick(Date.now()), ms)
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  worker.receive(e.data)
  if (e.data.kind === 'config') every(e.data.intervalMs)
}

every(worker.intervalMs)
