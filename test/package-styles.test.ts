import { expect, it } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { compileStyles } from '../src/style/compile.ts'

// What a consumer's page has is what the framework's styles say: it has no reset or page CSS of its own,
// as the site does (demo/chrome.css), which hid that these were missing (#706).

const css = compileStyles(loadStore('wat'))
const rules = css.split('\n').map((l) => l.trim())

it('sizes every component with its padding and border, at no specificity', () => {
  const i = rules.indexOf(':where([data-sem-c], [data-sem-c] *) { box-sizing: border-box; }')
  expect(i).toBeGreaterThan(0)
})

it('makes a stack that says no arrangement a column, so that its gap holds', () => {
  const rule = rules.find((r) => r.includes('[data-sem-c="stack"]:not([data-sem-direction])') && r.includes('flex-direction: column'))
  expect(rule).toContain(':not([data-sem-direction]):not([data-sem-layout]):not([data-sem-row-span])')
})

it('does not turn the width a component asks for in a row into a height in a column', () => {
  for (const slug of ['stat', 'search-field', 'date-field', 'time-field', 'time-axis'])
    expect(rules.find((r) => r.includes(`[data-sem-c="${slug}"]:is([data-sem-direction=column] > *`) && r.includes('flex:')), slug).toContain('flex: 0 1 auto')
})
