/**
 * Sets and maps of strings held compactly (#554). The indexes the host keeps per node (the rule
 * engine's links, the HTML index's parents, children and attributes) are mostly empty or hold one
 * member: a node has one parent, an object is linked from one subject. A `Set` or `Map` of its own
 * costs a hash table each (about 80 to 100 bytes for one member); here nothing costs nothing, one
 * member is the string itself, a few are an array, and only many are a `Set`.
 *
 * Arrays are never changed in place: adding or removing makes a new one, of exactly its length (a
 * pushed array keeps room for 16 more). So a holder being iterated is never changed under its
 * iteration, as a `Set` would be, and members keep the order they came in, as in a `Set`.
 *
 * Members are the strings the quads already hold: a member costs a pointer, not a copy.
 */

/** A set of strings: none, one, a few (an array, at most SMALL), or many (a Set). */
export type SmallSet = string | readonly string[] | Set<string> | undefined

/** A map from strings, as keys and values alternating (`[k1, v1, k2, v2, …]`); undefined when empty. */
export type SmallMap<V> = readonly (string | V)[] | undefined

/** The most members held in an array; a Set from one more on, an array again at half of it. */
export const SMALL = 8

const NONE: readonly string[] = []

export function has(s: SmallSet, v: string): boolean {
  if (s === undefined) return false
  if (typeof s === 'string') return s === v
  return Array.isArray(s) ? s.includes(v) : (s as Set<string>).has(v)
}

export function size(s: SmallSet): number {
  if (s === undefined) return 0
  if (typeof s === 'string') return 1
  return Array.isArray(s) ? s.length : (s as Set<string>).size
}

/** The members, in the order they came (a one-member set gives a new array). */
export function members(s: SmallSet): Iterable<string> {
  if (s === undefined) return NONE
  return typeof s === 'string' ? [s] : s
}

/** The members as a new array. */
export function toArray(s: SmallSet): string[] {
  if (s === undefined) return []
  return typeof s === 'string' ? [s] : [...s]
}

/** The set with `v` added: the same holder when it was there, or for a Set; store what it returns. */
export function add(s: SmallSet, v: string): SmallSet {
  if (s === undefined) return v
  if (typeof s === 'string') return s === v ? s : [s, v]
  if (!Array.isArray(s)) return (s as Set<string>).add(v)
  const a = s as readonly string[]
  if (a.includes(v)) return a
  if (a.length >= SMALL) return new Set([...a, v])
  const out = new Array<string>(a.length + 1)
  for (let i = 0; i < a.length; i++) out[i] = a[i]!
  out[a.length] = v
  return out
}

/** The set without `v`: store what it returns. */
export function remove(s: SmallSet, v: string): SmallSet {
  if (s === undefined) return undefined
  if (typeof s === 'string') return s === v ? undefined : s
  if (!Array.isArray(s)) {
    const set = s as Set<string>
    if (!set.delete(v)) return set
    return set.size > SMALL / 2 ? set : set.size === 1 ? set.values().next().value! : [...set]
  }
  const a = s as readonly string[]
  const i = a.indexOf(v)
  if (i < 0) return a
  if (a.length === 2) return a[1 - i]
  const out = new Array<string>(a.length - 1)
  for (let j = 0, k = 0; j < a.length; j++) if (j !== i) out[k++] = a[j]!
  return out
}

/** The value of `k`. */
export function get<V>(m: SmallMap<V>, k: string): V | undefined {
  if (m) for (let i = 0; i < m.length; i += 2) if (m[i] === k) return m[i + 1] as V
  return undefined
}

/** The map with `k` set to `v` (undefined: without `k`): store what it returns. */
export function put<V>(m: SmallMap<V>, k: string, v: V | undefined): SmallMap<V> {
  const at = m ? indexOf(m, k) : -1
  if (v === undefined) {
    if (at < 0) return m
    if (m!.length === 2) return undefined
    const out = new Array<string | V>(m!.length - 2)
    for (let j = 0, o = 0; j < m!.length; j += 2) if (j !== at) (out[o++] = m![j]!), (out[o++] = m![j + 1]!)
    return out
  }
  if (at >= 0) {
    ;(m as (string | V)[])[at + 1] = v
    return m
  }
  const n = m?.length ?? 0
  const out = new Array<string | V>(n + 2)
  for (let j = 0; j < n; j++) out[j] = m![j]!
  out[n] = k
  out[n + 1] = v
  return out
}

function indexOf<V>(m: readonly (string | V)[], k: string): number {
  for (let i = 0; i < m.length; i += 2) if (m[i] === k) return i
  return -1
}

/** The entries, in the order their keys came. */
export function* entries<V>(m: SmallMap<V>): Generator<[string, V]> {
  if (m) for (let i = 0; i < m.length; i += 2) yield [m[i] as string, m[i + 1] as V]
}

// --- bytes ------------------------------------------------------------------------------------
//
// What a footprint reports as bytes: an estimate of the JS heap the containers take, as V8 lays them
// out on 64 bits with pointer compression (Chrome, Node): a slot is 4 bytes. The strings members point
// to are not counted: they are the quads' own, shared with the store. Heap snapshots of the walk of
// the examples are the measure (scripts/memory-walk.ts); this is the running estimate.

/** One pointer or small integer. */
export const SLOT = 4
/** An object with `fields` properties held in the object. */
export const objectBytes = (fields: number) => 12 + SLOT * fields
/** An array of exactly `n` elements (its JSArray and backing store). */
export const arrayBytes = (n: number) => 16 + (n ? 8 + SLOT * n : 0)
/** V8's ordered hash tables: room for at least 4, doubled when full; a bucket per two entries. */
const table = (n: number, slots: number) => {
  let cap = 4
  while (cap < n) cap *= 2
  return 16 + 8 + 3 * SLOT + (cap / 2) * SLOT + cap * slots * SLOT
}
export const mapBytes = (n: number) => table(n, 3)
export const setBytes = (n: number) => table(n, 2)

/** The bytes of a SmallSet's own container (none for nothing or one member). */
export function setOfBytes(s: SmallSet): number {
  if (s === undefined || typeof s === 'string') return 0
  return Array.isArray(s) ? arrayBytes(s.length) : setBytes((s as Set<string>).size)
}

/** The bytes of a SmallMap's own array (not its values). */
export const mapOfBytes = <V>(m: SmallMap<V>) => (m ? arrayBytes(m.length) : 0)
