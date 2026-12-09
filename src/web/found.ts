// Elements a host effect acts on, found as they are added: the host is searched once, when the
// effect attaches, and after that only what a mutation added (or an attribute it watches put on an
// element) is looked at. A change costs what it added, not the size of the page (#608).

export interface Found<E extends Element> {
  /** Look at what these mutations added; true when they found any. */
  take(records: readonly MutationRecord[] | undefined): boolean
  /** The elements found that are still in the document (those that left are forgotten). */
  live(): E[]
}

export function found<E extends Element = Element>(host: Element, selector: string): Found<E> {
  const all = new Set<E>()
  const scan = (node: Node) => {
    if (node.nodeType !== 1) return
    const el = node as Element
    if (el.matches?.(selector)) all.add(el as E)
    for (const x of el.querySelectorAll?.<E>(selector) ?? []) all.add(x as E)
  }
  for (const x of host.querySelectorAll<E>(selector)) all.add(x as E)
  return {
    take(records) {
      const before = all.size
      for (const r of records ?? []) {
        if (r.type === 'childList') for (const n of r.addedNodes) scan(n)
        else if (r.type === 'attributes' && (r.target as Element).matches?.(selector)) all.add(r.target as E)
      }
      return all.size > before
    },
    live() {
      const out: E[] = []
      for (const el of all) {
        if (el.isConnected && el.matches(selector)) out.push(el)
        else if (!el.isConnected) all.delete(el)
      }
      return out
    },
  }
}
