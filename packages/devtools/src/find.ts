// Finding an app that does not offer itself (a production build): with Chrome's debugger.
//
// Semblance listens on the document and on the element it renders into, and a debugger can see what a
// listener closes over. So: the scopes of the page's listeners, searched a few properties deep for an
// EventBus and a DomRenderer over the same index. What is found goes into the page's registry, as if
// the app had put itself there, and the debugger lets go: everything after is the ordinary way.
//
// The two functions sent to the page refer to nothing outside themselves (agent.ts).
import type { DevtoolsRegistry, InspectedApp } from '../../../src/devtools.ts'

/** One command of the Chrome DevTools Protocol. */
export type Send = (method: string, params?: object) => Promise<unknown>

interface Remote {
  objectId?: string
  value?: unknown
}
interface Thrown {
  text: string
  exception?: { description?: string }
}
const thrown = (e: Thrown): string => e.exception?.description?.split('\n')[0] ?? e.text
interface Properties {
  result: { name: string; value?: Remote & { description?: string } }[]
  internalProperties?: { name: string; value?: Remote }[]
}
interface Sought {
  buses: Set<InspectedApp['bus']>
  renderers: Set<InspectedApp['renderer']>
  /** How deep below each object was looked. */
  seen: WeakMap<object, number>
}

const GROUP = 'semblance-find'
/** Listeners looked into; a page of many more has them on its rows, not on its document. */
const LISTENERS = 1500

/** In the page, on a scope: collect the buses and renderers within reach. Reads no getter: nothing of the page runs. */
function look(this: object, found: Sought): void {
  const DEEP = 3
  const own = (o: object, k: string): unknown => Object.getOwnPropertyDescriptor(o, k)?.value
  const plain = (v: unknown): v is object => typeof v === 'object' && v !== null && !(v instanceof Node) && v !== globalThis && !ArrayBuffer.isView(v)
  const visit = (o: object, left: number) => {
    if ((found.seen.get(o) ?? -1) >= left) return
    found.seen.set(o, left)
    const x = o as Record<string, unknown>
    if (plain(own(o, 'runtime')) && plain(own(o, 'projection')) && typeof x.emit === 'function') found.buses.add(o as never)
    if (plain(own(o, 'index')) && own(o, 'host') instanceof Element && typeof x.keyOf === 'function' && typeof x.nodeOf === 'function') found.renderers.add(o as never)
    if (!left) return
    for (const k of Object.keys(o).slice(0, 200)) {
      const v = own(o, k)
      if (plain(v)) visit(v, left - 1)
    }
  }
  visit(this, DEEP)
}

/** In the page: register each bus with the renderer that draws its projection. How many. */
function register(this: Sought, protocol: number): number {
  const at = globalThis as unknown as Record<symbol, DevtoolsRegistry | undefined>
  const registry = (at[Symbol.for('semblance.devtools')] ??= { protocol, apps: new Map(), next: 1 })
  const known = new Set([...registry.apps.values()].map((a) => a.bus))
  let n = 0
  for (const bus of this.buses) {
    const renderer = [...this.renderers].find((r) => r.index === bus.projection.index && r.host.isConnected)
    if (!renderer || known.has(bus)) continue
    const id = registry.next++
    registry.apps.set(id, { root: renderer.rootFocus, runtime: bus.runtime, projection: bus.projection, renderer, bus, flush: () => renderer.flush() })
    bus.runtime.onEnd(() => void registry.apps.delete(id))
    n++
  }
  return n
}

/** Look for apps in a page, and put those found into its registry: how many. */
export async function find(send: Send, protocol: number): Promise<number> {
  const evaluate = async (expression: string): Promise<string> => {
    const r = (await send('Runtime.evaluate', { expression, includeCommandLineAPI: true, objectGroup: GROUP })) as { result: Remote; exceptionDetails?: Thrown }
    if (r.exceptionDetails || !r.result.objectId) throw new Error(r.exceptionDetails ? thrown(r.exceptionDetails) : 'the page could not be searched')
    return r.result.objectId
  }
  const properties = async (objectId: string) => (await send('Runtime.getProperties', { objectId, ownProperties: true })) as Properties
  try {
    const sought = await evaluate('({ buses: new Set(), renderers: new Set(), seen: new WeakMap() })')
    // The window's listeners, then the document's and all below it, shadow trees too. (The console's
    // getEventListeners is not there for an extension.)
    const listeners: string[] = []
    for (const [target, below] of [['window', {}], ['document', { depth: -1, pierce: true }]] as const) {
      const r = (await send('DOMDebugger.getEventListeners', { objectId: await evaluate(target), ...below })) as { listeners: { handler?: Remote }[] }
      listeners.push(...r.listeners.flatMap((l) => l.handler?.objectId ?? []))
    }
    const one = async (listener: string) => {
      const scopes = (await properties(listener)).internalProperties?.find((p) => p.name === '[[Scopes]]')?.value?.objectId
      if (!scopes) return
      for (const { value } of (await properties(scopes)).result) {
        if (!value?.objectId || value.description === 'Global') continue
        await send('Runtime.callFunctionOn', { objectId: value.objectId, functionDeclaration: look.toString(), arguments: [{ objectId: sought }] })
      }
    }
    await Promise.all(listeners.slice(0, LISTENERS).map(one))
    const r = (await send('Runtime.callFunctionOn', { objectId: sought, functionDeclaration: register.toString(), arguments: [{ value: protocol }], returnByValue: true })) as { result: Remote; exceptionDetails?: Thrown }
    if (r.exceptionDetails) throw new Error(thrown(r.exceptionDetails))
    return r.result.value as number
  } finally {
    await send('Runtime.releaseObjectGroup', { objectGroup: GROUP })
  }
}
