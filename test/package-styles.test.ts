import { expect, it } from 'vitest'
import { loadStore } from '../src/node/load.ts'
import { MOD, NS } from '../src/ns.ts'
import { toHTML } from '../src/render/serialize.ts'
import { compileStyles } from '../src/style/compile.ts'
import { setup, SCREEN_LAYERS } from './helpers.ts'

// What a consumer's page has is what the framework's styles say: it has no reset or page CSS of its own,
// as the site does (demo/chrome.css), which hid that these were missing (#706).

const css = compileStyles(loadStore('wat'))
const rules = css.split('\n').map((l) => l.trim())

it('sizes every component with its padding and border, at no specificity', () => {
  const i = rules.indexOf(':where([data-sem-c], [data-sem-c] *) { box-sizing: border-box; }')
  expect(i).toBeGreaterThan(0)
  // What an island mounts and what the host puts in a slot keep the browser's: a class or an attribute
  // outweighs the rule above, which has none.
  for (const selector of ['.sem-island-mount *', '[data-sem-c="host-slot"] *']) expect(rules.find((r) => r.split(' {')[0]!.split(', ').includes(selector)), selector).toContain('{ box-sizing: revert; }')
})

it('makes a stack that says no arrangement a column, so that its gap holds', () => {
  const rule = rules.find((r) => r.includes('[data-sem-c="stack"]:not([data-sem-direction])') && r.includes('flex-direction: column'))
  expect(rule).toContain(':not([data-sem-direction]):not([data-sem-layout]):not([data-sem-row-span])')
})

it('does not turn the width a component asks for in a row into a height in a column', () => {
  for (const slug of ['stat', 'search-field', 'date-field', 'time-field', 'time-axis'])
    expect(rules.find((r) => r.includes(`[data-sem-c="${slug}"]:is([data-sem-direction=column] > *`) && r.includes('flex:')), slug).toContain('flex: 0 1 auto')
})

it.each(['sparql', 'function'] as const)('shows a progress bar unless it is inactive (%s rule)', (prefer) => {
  const bar = (id: string, says = '') => `<https://x/${id}> a <${NS.c}Progress> ; <${NS.c}label> "${id}" ; <${NS.c}value> 1 ; <${NS.c}max> 2 ${says} .`
  const { screen } = setup('wat', { modality: MOD.Screen, layers: SCREEN_LAYERS, prefer, languages: ['en'] }, 1, [bar('plain') + bar('on', `; <${NS.c}active> true`) + bar('off', `; <${NS.c}active> false`)])
  const hidden = ['plain', 'on', 'off'].map((id) => / hidden/.test(/^<[^>]*>/.exec(toHTML(screen.index, 'https://x/' + id))![0]))
  expect(hidden).toEqual([false, false, true])
})
