import type { Term } from '@rdfjs/types'
import { termKey } from '../rdf.ts'
import { numericInput } from '../numeric.ts'
import { exactValue } from './exact.ts'
export { NUMERIC } from '../numeric.ts'

/**
 * Interned terms: each distinct term gets a small integer id (0 = unbound), so rows are
 * arrays of numbers and keys are short. Ids are reference-counted by what holds them
 * (cached rows, group keys, values) and reused once free, so the table stays the size
 * of the state, however many terms came and went.
 */
export class Terms {
  private readonly ids = new Map<string, number>()
  private readonly terms: (Term | undefined)[] = [undefined]
  private readonly keys: string[] = ['']
  private readonly refs: number[] = [0]
  private readonly free: number[] = []
  private readonly numbers = new Map<number, number | undefined>()
  private readonly exacts = new Map<number, bigint | undefined>()
  /** Ids interned since the last sweep (the only ones that can be unretained). */
  private fresh: number[] = []

  /** The id of a term, interned (not retained: retain what you keep). */
  id(t: Term | undefined): number {
    if (!t) return 0
    const key = termKey(t)
    let id = this.ids.get(key)
    if (id === undefined) {
      id = this.free.pop() ?? this.terms.length
      this.ids.set(key, id)
      this.terms[id] = t
      this.keys[id] = key
      this.refs[id] = 0
      this.fresh.push(id)
    }
    return id
  }

  term(id: number): Term | undefined {
    return this.terms[id]
  }

  key(id: number): string {
    return this.keys[id] ?? ''
  }

  retain(id: number): void {
    if (id) this.refs[id]!++
  }

  /** Release a reference; an id nothing holds is freed. */
  release(id: number): void {
    if (!id || --this.refs[id]! > 0) return
    this.ids.delete(this.keys[id]!)
    this.terms[id] = undefined
    this.keys[id] = ''
    this.numbers.delete(id)
    this.exacts.delete(id)
    this.free.push(id)
  }

  /** Drop ids that were interned but never retained (lookups of passing terms). */
  sweep(): void {
    for (const id of this.fresh) if (this.terms[id] && this.refs[id] === 0) {
      this.refs[id] = 1
      this.release(id)
    }
    this.fresh = []
  }

  /** The numeric value of a numeric literal, else undefined (cached per id). */
  number(id: number): number | undefined {
    if (this.numbers.has(id)) return this.numbers.get(id)
    const t = this.terms[id]
    const input = t?.termType === 'Literal' ? numericInput(t.value, t.datatype.value) : undefined
    const v = input?.valid && !Number.isNaN(input.value) ? input.value : undefined
    this.numbers.set(id, v)
    return v
  }

  /** An integer or decimal literal's exact value, scaled by 10^18 (`exact.ts`), else undefined (cached per id). */
  exact(id: number): bigint | undefined {
    if (this.exacts.has(id)) return this.exacts.get(id)
    const t = this.terms[id]
    const v = t?.termType === 'Literal' ? exactValue(t.value, t.datatype.value) : undefined
    this.exacts.set(id, v)
    return v
  }

  get size(): number {
    return this.ids.size
  }
}
