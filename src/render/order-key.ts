// Order keys (sem:orderKey; docs/IVM.md §6.6): a sibling's place among siblings that have no
// ord: precedence. A key is a number, a string, or a tuple: U+0001, then components separated by
// U+0001, each "n" and a number or "s" and a string, optionally after "-" for descending. Tuples
// compare component by component (a shorter one first when it is a prefix), so a key made of (has
// a value, the value, the capture order) sorts rows by a column with missing values last and ties
// in capture order - and one row's key changing moves only that row, where a rank would renumber
// every row after it.
//
// The order is total (#603): a plain key is the tuple of its one component, so plain keys and
// tuples compare alike; in a component, numbers come before strings, numbers by value, strings by
// code point, and a descending component reverses all of that; an ascending component comes
// before a descending one. Keys that compare equal so far (1 and 1.0, a plain 5 and the tuple of
// 5) are ordered by their text, by code point, so only equal keys compare equal: siblings sort the
// same whatever order they were added in.

export const TUPLE = '\u0001'

/** A tuple key from its components: numbers, strings, or { desc } wrappers. */
export function tupleKey(parts: (number | string | { desc: number | string })[]): string {
  return (
    TUPLE +
    parts
      .map((p) => {
        const desc = typeof p === 'object'
        const v = desc ? p.desc : p
        return (desc ? '-' : '') + (typeof v === 'number' ? 'n' + String(v) : 's' + v)
      })
      .join(TUPLE)
  )
}

/** One component of a key: a number or a string, ascending or descending. */
interface Part {
  desc: boolean
  num?: number
  str: string
}

/** An order key, parsed once (compare with compareParsed). */
export interface ParsedKey {
  readonly text: string
  readonly parts: readonly Part[]
}

const numeric = (s: string): number | undefined => {
  if (s.trim() === '') return undefined
  const n = Number(s)
  return Number.isNaN(n) ? undefined : n
}

function component(c: string): Part {
  const desc = c.startsWith('-')
  const body = desc ? c.slice(1) : c
  const payload = body.slice(1)
  const num = body[0] === 'n' ? numeric(payload) : undefined
  return { desc, num, str: payload }
}

export function parseKey(text: string): ParsedKey {
  if (text.startsWith(TUPLE)) return { text, parts: text.slice(1).split(TUPLE).map(component) }
  return { text, parts: [{ desc: false, num: numeric(text), str: text }] }
}

/** Two strings by code point (UTF-16 code units order surrogate pairs below U+E000…U+FFFF). */
export function compareCodePoints(a: string, b: string): number {
  if (a === b) return 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i)
    let y = b.charCodeAt(i)
    if (x === y) continue
    if (x >= 0xd800 && y >= 0xd800) {
      // Surrogates (U+D800…U+DFFF, standing for U+10000 and up) go above U+E000…U+FFFF.
      x += x < 0xe000 ? 0x2000 : -0x800
      y += y < 0xe000 ? 0x2000 : -0x800
    }
    return x < y ? -1 : 1
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0
}

function comparePart(x: Part, y: Part): number {
  if (x.desc !== y.desc) return x.desc ? 1 : -1
  let d: number
  if (x.num !== undefined) d = y.num === undefined ? -1 : x.num < y.num ? -1 : x.num > y.num ? 1 : 0
  else d = y.num !== undefined ? 1 : compareCodePoints(x.str, y.str)
  return x.desc ? -d : d
}

/** Parsed order keys: a total order, 0 only for the same key text. */
export function compareParsed(a: ParsedKey, b: ParsedKey): number {
  if (a.text === b.text) return 0
  const pa = a.parts
  const pb = b.parts
  const n = Math.min(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const d = comparePart(pa[i]!, pb[i]!)
    if (d) return d
  }
  if (pa.length !== pb.length) return pa.length < pb.length ? -1 : 1
  return compareCodePoints(a.text, b.text)
}

/** Order keys: a total order (see above), 0 only for the same key. */
export function compareKeys(a: string, b: string): number {
  return a === b ? 0 : compareParsed(parseKey(a), parseKey(b))
}
