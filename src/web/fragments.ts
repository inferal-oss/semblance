import type { EventBus } from '../behaviour/events.ts'
import { indexedDbBackend } from '../persistence.ts'
import type { Runtime } from '../runtime.ts'

/**
 * Fragmented collections in a browser (docs/RETENTION.md §9): their fragments in IndexedDB, which they
 * leave memory for only once the browser keeps it (persistent storage, unless ret:bestEffort), and their
 * announcements (ret:Pressure, ret:Lost, ret:KeptInMemory) on the bus. `mount` does this; a host that
 * wires its own bus calls it once the bus exists.
 */
export function browserFragments(runtime: Runtime, bus: EventBus): void {
  Object.assign(runtime.fragments.opts, {
    emit: (type: string, node: string) => void bus.emit(type, node),
    persisted: () => globalThis.navigator?.storage?.persist?.() ?? Promise.resolve(false),
    storage: () => (typeof indexedDB === 'undefined' ? undefined : indexedDbBackend('semblance-fragments')),
  })
  if (runtime.fragments.collections.size) {
    const b = runtime.fragments.opts.storage!()
    if (b) void runtime.fragments.use(b)
  }
}
