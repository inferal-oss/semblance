// The cost cases of test/cost-interactions.test.ts on Oxigraph, a file of its own: on Oxigraph the
// whole site's rounds take minutes, and with its own file the full suite's shards stay within their limit.
import { describe, expect, it } from 'vitest'
import { costHarness, grownCost } from './cost-harness.ts'
import { BOARD, blockEditor, pick, siteInteractions } from './cost-site.ts'

describe('interaction cost across the site (oxigraph)', () => {
  it('is the same for each interaction as the app, its history and the collections around it grow', () => {
    const h = costHarness('oxigraph')
    h.events(250)
    const { interactions, grow } = siteInteractions(h)
    expect(grownCost(pick(interactions, (name) => !BOARD.includes(name)), h.measure, grow)).toEqual([])
  }, 900_000)

  // As on the engines (#651). A board of 60 more cards rather than 200: each move re-renders the whole
  // board, which on Oxigraph takes long enough at 200 to run past the test's limit.
  it.fails('is the same for a card moved, removed and undone as the board grows (#651)', () => {
    const h = costHarness('oxigraph')
    h.events(250)
    const { interactions, grow } = siteInteractions(h, 60)
    expect(grownCost(pick(interactions, (name) => BOARD.includes(name)), h.measure, grow)).toEqual([])
  }, 900_000)
})

describe('typing in the block editor (oxigraph)', () => {
  it('costs the same as the document and its history grow', () => {
    const b = blockEditor('oxigraph')
    const grew = grownCost({ typing: b.typing }, b.measure, b.grow)
    expect(b.value('p2')).toBe('Second line')
    expect(grew).toEqual([])
  }, 300_000)
})
