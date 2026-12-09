// The string literals of a TypeScript source (quoted strings and the chunks of template literals),
// with their lines: a small tokenizer for checks that read source (test/phrases.test.ts).
const unescape = (c: string) => ({ n: '\n', t: '\t', r: '\r' })[c] ?? c

export function literals(src: string): { text: string; line: number; at: number }[] {
  const out: { text: string; line: number; at: number }[] = []
  let i = 0
  const n = src.length
  const lineOf = (k: number) => src.slice(0, k).split('\n').length
  const stack: number[] = [] // brace depth per open template substitution
  let depth = 0
  let prev = '' // last significant char
  const readString = (q: string) => {
    const start = i++
    let s = ''
    while (i < n && src[i] !== q) { if (src[i] === '\\') { s += unescape(src[i + 1]!); i += 2 } else s += src[i++] }
    i++
    out.push({ text: s, line: lineOf(start), at: start })
  }
  const readTemplate = () => { // at a chunk start (after ` or })
    const start = i
    let s = ''
    while (i < n) {
      if (src[i] === '\\') { s += unescape(src[i + 1]!); i += 2; continue }
      if (src[i] === '`') { i++; out.push({ text: s, line: lineOf(start), at: start }); return }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; out.push({ text: s, line: lineOf(start), at: start }); stack.push(depth); return }
      s += src[i++]
    }
  }
  while (i < n) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue }
    if (c === '"' || c === "'") { readString(c); prev = 'x'; continue }
    if (c === '`') { i++; readTemplate(); prev = 'x'; continue }
    if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(prev)) { // a regular expression
      i++
      let cls = false
      while (i < n && (cls || src[i] !== '/')) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++ }
      i++
      while (/[a-z]/.test(src[i] ?? '')) i++
      prev = 'x'
      continue
    }
    if (c === '{') depth++
    if (c === '}') {
      if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); i++; readTemplate(); prev = 'x'; continue }
      depth--
    }
    if (!/\s/.test(c)) {
      if (/[A-Za-z0-9_$]/.test(c)) {
        let w = ''
        while (i < n && /[A-Za-z0-9_$]/.test(src[i])) w += src[i++]
        prev = w === 'return' || w === 'typeof' || w === 'case' ? '' : 'x'
        continue
      }
      prev = c === ')' || c === ']' ? 'x' : c
    }
    i++
  }
  return out
}
