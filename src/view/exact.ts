// Exact numbers for maintained aggregates (docs/IVM.md §6.5): xsd:integer and xsd:decimal values
// as a BigInt scaled by 10^18, the precision of an xsd:decimal in Semblance's engines and in
// Oxigraph, so sums and their retractions are exact and AVG divides as evaluation does.
import { numericInput } from '../numeric.ts'

const XSD = 'http://www.w3.org/2001/XMLSchema#'
/** Fraction digits of an xsd:decimal. */
export const SCALE_DIGITS = 18
export const SCALE = 10n ** BigInt(SCALE_DIGITS)

/** The exact value of a valid integer or decimal lexical form, scaled by 10^18 (fraction digits past 18 cut, as the engines read them); undefined for anything else. */
export function exactValue(lexical: string, datatype: string): bigint | undefined {
  const input = numericInput(lexical, datatype)
  if (!input.valid || input.family === 'float' || input.family === 'double' || datatype === XSD + 'double' || datatype === XSD + 'float') return undefined
  const s = lexical.trim()
  const negative = s[0] === '-'
  const body = s[0] === '-' || s[0] === '+' ? s.slice(1) : s
  const dot = body.indexOf('.')
  const whole = dot < 0 ? body : body.slice(0, dot)
  const fraction = (dot < 0 ? '' : body.slice(dot + 1)).slice(0, SCALE_DIGITS).padEnd(SCALE_DIGITS, '0')
  const v = BigInt((whole || '0') + fraction)
  return negative ? -v : v
}

/** A scaled value as xsd:decimal text: no point when integral ("2"), else "2.5", "-0.3". */
export function decimalText(v: bigint): string {
  const negative = v < 0n
  const m = negative ? -v : v
  const whole = (m / SCALE).toString()
  const fraction = (m % SCALE).toString().padStart(SCALE_DIGITS, '0').replace(/0+$/, '')
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '')
}

/** A scaled value as a double, correctly rounded. */
export const exactNumber = (v: bigint): number => Number(decimalText(v))
