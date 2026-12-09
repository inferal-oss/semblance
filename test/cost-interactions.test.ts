// Constant cost (ground rule 6) for the interactions across the site's examples and gallery, on
// Semblance's engines (Oxigraph's run is test/cost-interactions-oxigraph.test.ts, a file of its own
// for its time): each costs the same before and after the app and its history grew (the todo list by
// 300 items, the change log by 250 events) and the collections around it grew (the kanban board by
// 200 cards in another lane, the spreadsheet by ten rows). The cases are in test/cost-site.ts.
import { describe, expect, it } from 'vitest'
import { costHarness, grownCost } from './cost-harness.ts'
import { BOARD, blockEditor, pick, siteInteractions } from './cost-site.ts'

describe.each(['wat', 'rust'] as const)('interaction cost across the site (%s)', (kind) => {
  it('is the same for each interaction as the app, its history and the collections around it grow', () => {
    const h = costHarness(kind)
    h.events(250) // beyond the change log's bound, so retirement is part of every measurement
    const { interactions, grow } = siteInteractions(h)
    expect(grownCost(pick(interactions, (name) => !BOARD.includes(name)), h.measure, grow)).toEqual([])
  }, 600_000)

  // A card's move reads every card of the board (#651): the lane counts' provenance and a watched path.
  it.fails('is the same for a card moved, removed and undone as the board grows (#651)', () => {
    const h = costHarness(kind)
    h.events(250)
    const { interactions, grow } = siteInteractions(h)
    expect(grownCost(pick(interactions, (name) => BOARD.includes(name)), h.measure, grow)).toEqual([])
  }, 600_000)
})

describe.each(['wat', 'rust'] as const)('typing in the block editor (%s)', (kind) => {
  it('costs the same as the document and its history grow', () => {
    const b = blockEditor(kind)
    const grew = grownCost({ typing: b.typing }, b.measure, b.grow)
    expect(b.value('p2')).toBe('Second line')
    expect(grew).toEqual([])
  }, 300_000)
})
