// The cost cases of the site's interactions (test/cost-interactions.test.ts on Semblance's engines,
// test/cost-interactions-oxigraph.test.ts on Oxigraph): each interaction where it happens on the site,
// what grows around it, and a block editor of its own to type in. test/cost-harness.ts measures them.
import { parseHTML } from 'linkedom'
import { EventBus } from '../src/behaviour/events.ts'
import { domPoint } from '../src/behaviour/text.ts'
import { loadStore, type StoreKind } from '../src/node/load.ts'
import { DEFAULT_LAYERS, MOD, NS } from '../src/ns.ts'
import { DomRenderer } from '../src/render/dom.ts'
import { Runtime } from '../src/runtime.ts'
import { meter, type CostHarness, type Interaction } from './cost-harness.ts'
import { fakeLayout } from './drag-layout.ts'

const UI = 'https://semblance.dev/demo#'
const KB = 'https://semblance.dev/demo/kanban#'
const SS = 'https://semblance.dev/demo/sheet#'
const NS_C = 'https://semblance.dev/ns/component#'

/** The interactions, each where it happens on the site, and what grows around them. */
export function siteInteractions(h: CostHarness, cards = 200) {
  const { document, fire, store, runtime } = h
  const f = store.factory
  const kanban = () => h.root('ex-kanban')
  const card = (title: string) => [...kanban().querySelectorAll('[data-sem-c=board-card]')].find((li) => li.querySelector('.sem-title')!.textContent === title)! as HTMLElement
  const control = (title: string, label: string) => card(title).querySelector(`button[aria-label^="${label}"]`)!
  const visibleButton = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === text && h.visible(b))!
  const press = (el: Element, key: string, mods: object = {}) => h.key(key, mods, el)
  const { rectOf, pointer } = fakeLayout(h, { width: 300, row: 60 })
  /** Drag a card to the top half of the i-th card of lane z (or past the last). */
  const drag = (title: string, z: number, i: number) => {
    const el = card(title)
    const r = rectOf(el)
    pointer(el, 'pointerdown', r.left + 20, r.top + 20)
    pointer(document, 'pointermove', r.left + 30, r.top + 30)
    pointer(document, 'pointermove', z * 300 + 140, 100 + i * 60 + 10)
    pointer(document, 'pointerup', z * 300 + 140, 100 + i * 60 + 10)
    h.shell.flush()
  }
  const input = (el: HTMLInputElement, text: string) => {
    el.value = text
    Object.assign(el, { selectionStart: text.length, selectionEnd: text.length })
    fire(el, 'input')
    h.shell.flush()
  }
  const sheetCell = (name: string) => h.shell.nodeOf(SS + name + '/~root') as HTMLElement
  const tree = () => h.root('dt-tree-classes')
  const treeLabels = () => [...tree().querySelectorAll('[role=treeitem] > .sem-row > .sem-label')] as HTMLElement[]
  const country = () => h.root('inp-combo-country').querySelector('.sem-ta-field > input') as HTMLInputElement
  const docsLinks = () => [...document.querySelectorAll('[data-sem-c=nav-list] button')].filter((b) => h.visible(b)) as HTMLElement[]

  const interactions: Record<string, Interaction> = {
    // A card removed, and brought back (the board's undo).
    delete: {
      show: () => h.showExample('ExKanban'),
      act: () => {
        h.click(control('Write the persistence guide', 'Remove'))
        h.click(visibleButton('Undo'))
      },
    },
    // A move, undone, redone, and moved back by hand: the undo log is read over the whole history.
    undoRedo: {
      show: () => h.showExample('ExKanban'),
      act: () => {
        h.click(control('Toast overlaps the dock', 'Move to Doing'))
        h.click(visibleButton('Undo'))
        h.click(visibleButton('Redo'))
        h.click(control('Toast overlaps the dock', 'Move to Done'))
      },
    },
    // A card moved to the next lane and back by its arrow keys.
    reorderKeys: {
      show: () => h.showExample('ExKanban'),
      act: () => {
        press(card('Write the persistence guide'), 'ArrowRight')
        press(card('Write the persistence guide'), 'ArrowLeft')
      },
    },
    // A card dragged to the top of its lane, and to its end.
    dragDrop: {
      show: () => h.showExample('ExKanban'),
      act: () => {
        drag('Write the persistence guide', 0, 0)
        drag('Write the persistence guide', 0, 3)
      },
    },
    // A table sorted by its first column, one way and the other.
    sortTable: {
      show: () => h.showExample('ExWarehouse'),
      act: () => {
        const sort = () => h.root('ex-warehouse').querySelector('[data-sem-c=table] thead button.sem-sort') as HTMLElement
        h.click(sort())
        h.click(sort())
      },
    },
    // The data grid filtered by text, and the filter cleared.
    filterGrid: {
      show: () => h.showGroup('GroupData'),
      act: () => {
        const search = () => h.root('dt-grid-filterText').querySelector('input') as HTMLInputElement
        input(search(), 'fetch')
        input(search(), '')
      },
    },
    // The data grid's window over its members, a page older and back to the newest.
    windowPaging: {
      show: () => h.showGroup('GroupData'),
      act: () => {
        h.click(h.node('dt-grid-logGrid/~older'))
        h.click(h.node('dt-grid-logGrid/~newer'))
      },
    },
    // The arrow keys: the tree's first node collapsed and expanded (the tree moves its focus in the
    // page alone, by its roving tabindex: no state, so nothing to measure there).
    arrowKeysTree: {
      show: () => h.showGroup('GroupData'),
      act: () => {
        press(treeLabels()[0]!, 'ArrowLeft')
        press(treeLabels()[0]!, 'ArrowRight')
      },
    },
    // The arrow keys in a combobox's list: the highlighted option moves down and back up.
    arrowKeysList: {
      show: () => {
        h.showGroup('GroupInputs')
        input(country(), 'ur')
      },
      act: () => {
        press(country(), 'ArrowDown')
        press(country(), 'ArrowUp')
      },
    },
    // The tree's first node collapsed and expanded by its twisty.
    expandTree: {
      show: () => h.showGroup('GroupData'),
      act: () => {
        const twisty = () => tree().querySelector('[role=treeitem] > .sem-row > .sem-twisty') as HTMLElement
        h.click(twisty())
        h.click(twisty())
      },
    },
    // A dialog opened by its button and closed by its ✕.
    dialog: {
      show: () => h.showGroup('GroupOverlays'),
      act: () => {
        h.click(h.root('ov-open-dialog'))
        h.click(h.root('ov-dialog').querySelector('.sem-panel .sem-close')!)
      },
    },
    // A combobox's list filtered as one types, and cleared.
    typeahead: {
      show: () => h.showGroup('GroupInputs'),
      act: () => {
        input(country(), 'CURA')
        input(country(), '')
      },
    },
    // A value the sheet's formulas read, retyped: the formulas downstream recalculate.
    sheetFormula: {
      show: () => h.showExample('ExSheet'),
      act: () => {
        const b4 = () => sheetCell('B4').querySelector('input') as HTMLInputElement
        input(b4(), '4001')
        input(b4(), '4000')
      },
    },
    // Two of the Docs' many sections, one after the other, by their links.
    links: {
      show: () => h.setApp('page', 'Docs'),
      act: () => {
        h.click(docsLinks()[2]!)
        h.click(docsLinks()[1]!)
      },
    },
  }

  /** The app and its history grow, the board by `cards` cards in Done, the sheet by ten rows. */
  const grow = () => {
    h.showExample('ExTodo') // its field is where the history is typed
    h.grow(300)
    h.events(250)
    const board = f.namedNode(UI + 'ex-kanban-board')
    const add = Array.from({ length: cards }, (_, i) => {
      const c = f.namedNode(`${KB}grown-${i}`)
      return [
        f.quad(c, f.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), f.namedNode(KB + 'Card')),
        f.quad(c, f.namedNode(KB + 'title'), f.literal(`Grown ${i}`)),
        f.quad(c, f.namedNode(KB + 'column'), f.namedNode(KB + 'done')),
        f.quad(c, f.namedNode(KB + 'rank'), f.literal(String(100 + i), f.namedNode('http://www.w3.org/2001/XMLSchema#integer'))),
        f.quad(board, f.namedNode(NS_C + 'card'), c),
      ]
    }).flat()
    runtime.apply({ remove: [], add })
    h.showExample('ExSheet')
    for (let i = 0; i < 10; i++) h.click([...document.querySelectorAll('[data-sem-c=sheet] button')].find((b) => b.textContent!.trim() === 'Add a row')!)
    h.shell.flush()
  }
  return { interactions, grow }
}

/** The board's cases: a card removed, moved, dragged, undone and redone. */
export const BOARD = ['delete', 'undoRedo', 'reorderKeys', 'dragDrop']
export const pick = (all: Record<string, Interaction>, keep: (name: string) => boolean) => Object.fromEntries(Object.entries(all).filter(([name]) => keep(name)))

// Typing in a block editor (ontology/components/block-editor.ttl), as the browser sends it: a caret
// put in a block, beforeinput events over it. Mounted on its own, since the browser's selection is a
// stand-in here (linkedom has none). A character typed and taken back costs the same in a document
// of four blocks and one of three hundred more, after hundreds of edits.
const EX = 'https://example.org/notes#'

/** A stand-in for the browser's Selection. */
class FakeSelection {
  anchorNode: Node | null = null
  anchorOffset = 0
  focusNode: Node | null = null
  focusOffset = 0
  get rangeCount() {
    return this.anchorNode ? 1 : 0
  }
  get isCollapsed() {
    return this.anchorNode === this.focusNode && this.anchorOffset === this.focusOffset
  }
  setBaseAndExtent(a: Node, ao: number, f: Node, fo: number) {
    Object.assign(this, { anchorNode: a, anchorOffset: ao, focusNode: f, focusOffset: fo })
  }
  getRangeAt() {
    return { startContainer: this.anchorNode!, startOffset: this.anchorOffset, endContainer: this.focusNode!, endOffset: this.focusOffset }
  }
}

export function blockEditor(kind: StoreKind) {
  const store = loadStore(kind, `
@prefix c: <${NS.c}> .
@prefix blk: <${NS.blk}> .
@prefix beh: <${NS.beh}> .
@prefix po: <${NS.po}> .
@prefix co: <${NS.co}> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix ex: <${EX}> .
ex:page a c:Stack ; c:children ( ex:editor ex:undo ex:redo ) .
ex:editor a c:BlockEditor ; c:label "Notes" ; c:of ex:doc ; c:editable true ; c:undoer ex:undo ; c:redoer ex:redo .
ex:undo a c:Button , beh:Undoer ; c:label "Undo" .
ex:redo a c:Button , beh:Redoer ; c:label "Redo" .
ex:doc a blk:Document ; po:contains ex:p1 , ex:p2 , ex:p3 , ex:p4 .
ex:p1 a blk:Paragraph ; rdf:value "Hello world" ; co:nextItem ex:p2 .
ex:p2 a blk:Paragraph ; rdf:value "Second line" ; co:nextItem ex:p3 .
ex:p3 a blk:Paragraph ; rdf:value "Third line" ; co:nextItem ex:p4 .
ex:p4 a blk:Paragraph ; rdf:value "The last line" .
`)
  const runtime = new Runtime(store)
  const screen = runtime.project({ modality: MOD.Screen, layers: DEFAULT_LAYERS, prefer: 'sparql', name: 'screen', roots: [EX + 'page'] }, (e) => {
    throw e
  })
  const { document, window } = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>')
  const selection = new FakeSelection()
  Object.assign(document, { getSelection: () => selection })
  const app = document.getElementById('app')!
  const renderer = new DomRenderer(screen.index, app, EX + 'page')
  renderer.flush()
  const bus = new EventBus(runtime, screen, { prefer: 'sparql' })
  bus.attach(renderer, () => renderer.flush())
  const region = () => app.querySelector('[data-sem-text-root]')!
  Object.defineProperty(document, 'activeElement', { get: () => region(), configurable: true })
  const { measure } = meter(store, screen, renderer, runtime)
  const select = (b: string, offset: number, end = offset) => {
    const at = domPoint(region(), { node: EX + b, offset })!
    const to = domPoint(region(), { node: EX + b, offset: end })!
    selection.setBaseAndExtent(at.node, at.offset, to.node, to.offset)
    document.dispatchEvent(new window.Event('selectionchange'))
  }
  const input = (inputType: string, data?: string) => {
    const range = selection.getRangeAt()
    const e = Object.assign(new window.Event('beforeinput', { bubbles: true, cancelable: true }), { inputType, data: data ?? null, getTargetRanges: () => [range] })
    ;(selection.anchorNode!.parentElement ?? region()).dispatchEvent(e)
    renderer.flush()
  }
  const value = (b: string) => store.match(store.factory.namedNode(EX + b), store.factory.namedNode(NS.rdf + 'value'), null)[0]?.object.value
  /** A character typed at the end of the second block, and taken back. */
  const typing = () => {
    const end = value('p2')!.length
    select('p2', end)
    input('insertText', 'x')
    // Backspace: the browser's target range is the character before the caret.
    select('p2', end, end + 1)
    input('deleteContentBackward')
  }
  /** 300 more blocks after the last, and 250 more edits in the last. */
  const grow = () => {
    const f = store.factory
    const n = (local: string) => f.namedNode(EX + local)
    const add = [f.quad(n('p4'), f.namedNode(NS.co + 'nextItem'), n('g0'))]
    for (let i = 0; i < 300; i++)
      add.push(
        f.quad(n('doc'), f.namedNode(NS.po + 'contains'), n(`g${i}`)),
        f.quad(n(`g${i}`), f.namedNode(NS.rdf + 'type'), f.namedNode(NS.blk + 'Paragraph')),
        f.quad(n(`g${i}`), f.namedNode(NS.rdf + 'value'), f.literal(`Grown block ${i}`)),
        ...(i < 299 ? [f.quad(n(`g${i}`), f.namedNode(NS.co + 'nextItem'), n(`g${i + 1}`))] : []),
      )
    runtime.apply({ remove: [], add })
    renderer.flush()
    for (let i = 0; i < 125; i++) {
      const end = value('p4')!.length
      select('p4', end)
      input('insertText', 'y')
      select('p4', end, end + 1)
      input('deleteContentBackward')
    }
  }
  return { typing, grow, measure, value }
}

