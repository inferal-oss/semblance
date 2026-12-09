// How a control presents one of its options (c:OptionControl, c:presents a c:OptionPresentation):
// disabled with a reason (shown, focusable, aria-disabled, its reason the tooltip and accessible
// description, refused by every way of choosing it, said in text), another label, a symbol, a
// tooltip, a description. The SPARQL rules and their function twins render the same after every step.
import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/behaviour/events.ts'
import { loadStore, type StoreKind } from '../src/node/load.ts'
import { A11Y, KEY, MOD, NS, SEM, STY } from '../src/ns.ts'
import { DomRenderer } from '../src/render/dom.ts'
import { toText } from '../src/render/serialize.ts'
import { Runtime } from '../src/runtime.ts'
import { compileStyles } from '../src/style/compile.ts'

const EX = 'https://example.org/presents#'
const graph = `
@prefix ex: <${EX}> .
@prefix c: <https://semblance.dev/ns/component#> .
@prefix sem: <https://semblance.dev/ns/core#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix nav: <https://semblance.dev/ns/navigation#> .

ex:backend a rdf:Property ; rdfs:label "Backend" ; rdfs:range ex:Backend .
ex:tcg a ex:Backend ; rdfs:label "TCG" ; sem:order 1 .
ex:hvf a ex:Backend ; rdfs:label "HVF" ; sem:order 2 .
ex:kvm a ex:Backend ; rdfs:label "KVM" ; sem:order 3 .
ex:run ex:backend ex:hvf .

ex:page a c:Stack ; c:children ( ex:pick ex:other ex:named ex:choose ex:radios ex:chips ) .
ex:features a rdf:Property ; rdfs:label "Features" ; rdfs:range ex:Feature .
ex:gpu a ex:Feature ; rdfs:label "GPU" ; sem:order 1 .
ex:net a ex:Feature ; rdfs:label "Network" ; sem:order 2 .
ex:usb a ex:Feature ; rdfs:label "USB" ; sem:order 3 .
ex:run ex:features ex:net .
# KVM is disabled here, with a reason in one language; on a compact screen, a picker.
ex:pick a c:Segmented ; c:controls ex:run ; c:property ex:backend ; c:compactAs c:Picker ;
    c:presents [ c:option ex:kvm ; c:disabled true ; c:reason "KVM needs a Linux host" ] .
# The same property and options, presented as they are: the presentation is the control's.
ex:other a c:Segmented ; c:label "Any backend" ; c:controls ex:run ; c:property ex:backend .
# Listed options; a named presentation with a translated reason, one disabled with no reason, and
# one with another label (translated), a symbol and a description.
ex:named a c:Segmented ; c:label "Listed" ; c:controls ex:run ; c:property ex:backend ; c:options ( ex:tcg ex:kvm ex:hvf ) ;
    c:presents ex:named-kvm , ex:named-tcg , ex:named-hvf .
ex:named-kvm c:option ex:kvm ; c:disabled true ; c:reason "KVM needs a Linux host"@en , "KVM потребує Linux"@uk .
ex:named-tcg c:option ex:tcg ; c:disabled true .
ex:named-hvf c:option ex:hvf ; c:label "Apple HVF"@en , "HVF від Apple"@uk ; sem:symbol "◆" ; c:help "Fast on a Mac" .
# The other choosers, presenting the same way.
ex:choose a c:Choice ; c:label "Choice" ; c:controls ex:run ; c:property ex:backend ;
    c:presents [ c:option ex:kvm ; c:disabled true ; c:reason "KVM needs a Linux host" ] ,
               [ c:option ex:tcg ; c:label "TCG (emulated)" ; c:tooltip "Slow" ] .
ex:radios a c:RadioGroup ; c:label "Radios" ; c:controls ex:run ; c:property ex:backend ;
    c:presents [ c:option ex:kvm ; c:disabled true ; c:reason "KVM needs a Linux host" ] ,
               [ c:option ex:tcg ; c:help "Emulated, slow" ; c:tooltip "Software" ] .
ex:chips a c:Chips ; c:controls ex:run ; c:property ex:features ;
    c:presents [ c:option ex:gpu ; c:disabled true ; c:reason "No GPU passthrough" ] ,
               [ c:option ex:usb ; c:label "USB devices" ] .
`

function mount(kind: StoreKind, prefer: 'sparql' | 'function', languages: string[] = []) {
  const { document, window } = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>')
  const store = loadStore(kind, graph)
  const runtime = new Runtime(store)
  const layers = [A11Y.Layer, STY.Layer, SEM.TooltipLayer, KEY.Layer]
  const fail = (e: unknown) => {
    throw e
  }
  const screen = runtime.project({ modality: MOD.Screen, layers, prefer, languages, name: 'screen', roots: [EX + 'page'] }, fail)
  const text = runtime.project({ modality: MOD.Text, layers: [], prefer, languages, name: 'text', roots: [EX + 'page'] }, fail)
  const dom = new DomRenderer(screen.index, document.getElementById('app')!, EX + 'page')
  dom.flush()
  const bus = new EventBus(runtime, screen, { prefer })
  bus.attach(dom, () => dom.flush())
  const root = (id: string) => [...document.querySelectorAll('*')].find((e) => dom.keyOf(e) === `${EX}${id}/~root`) as HTMLElement
  const option = (id: string, name: string) => [...root(id).querySelectorAll('button')].find((b) => b.textContent === name) as HTMLElement
  const click = (el: Element) => (el.dispatchEvent(new window.Event('click', { bubbles: true })), dom.flush())
  const press = (el: Element, key: string) => {
    const e = new window.Event('keydown', { bubbles: true, cancelable: true }) as unknown as KeyboardEvent
    Object.assign(e, { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })
    el.dispatchEvent(e)
    dom.flush()
  }
  const f = store.factory
  const value = () => store.match(f.namedNode(EX + 'run'), f.namedNode(EX + 'backend'), null)[0]?.object.value
  const choose = (v: string) => {
    runtime.apply({ remove: store.match(f.namedNode(EX + 'run'), f.namedNode(EX + 'backend'), null), add: [f.quad(f.namedNode(EX + 'run'), f.namedNode(EX + 'backend'), f.namedNode(v))] })
    dom.flush()
  }
  const seen = () => ({ html: ['pick', 'other', 'named', 'choose', 'radios', 'chips'].map((id) => root(id).outerHTML), text: toText(text.index, EX + 'page') })
  const features = () => store.match(f.namedNode(EX + 'run'), f.namedNode(EX + 'features'), null).map((q) => q.object.value).sort()
  return {
    features, store, runtime, screen, bus, root, option, click, press, value, choose, seen, f, dispose: () => (runtime.dispose(), store.dispose?.()) }
}

describe('c:Segmented: options presented by the control', () => {
  for (const kind of ['wat', 'oxigraph'] as const) {
    it(`renders the same by SPARQL as by function, step by step (${kind})`, () => {
      const [sparql, fn] = (['sparql', 'function'] as const).map((prefer) => mount(kind, prefer))
      const both = (step: (m: ReturnType<typeof mount>) => void) => {
        step(sparql!)
        step(fn!)
        const seen = sparql!.seen()
        expect(seen).toEqual(fn!.seen())
        return seen
      }
      both(() => {})
      // A click on it writes nothing; on another option, it does.
      both((m) => m.click(m.option('pick', 'KVM')))
      both((m) => m.click(m.option('pick', 'TCG')))
      // The chips refuse theirs, on or off; another toggles.
      both((m) => m.click([...m.root('chips').querySelectorAll('button')].find((b) => b.textContent === 'GPU')!))
      both((m) => m.click([...m.root('chips').querySelectorAll('button')].find((b) => b.textContent === 'USB devices')!))
      // The value is an unavailable option (written elsewhere): pressed, and still unavailable.
      both((m) => m.choose(EX + 'kvm'))
      // Lifting the presentation makes it an option like the others.
      const f = sparql!.f
      const lift = (m: ReturnType<typeof mount>) => {
        const gone = m.store.match(f.namedNode(EX + 'named'), f.namedNode(NS.c + 'presents'), f.namedNode(EX + 'named-tcg'))
        m.runtime.apply({ remove: gone, add: [] })
      }
      const after = both((m) => (lift(m), m.choose(EX + 'hvf')))
      expect(after.html[2]).not.toMatch(/aria-disabled="true"[^>]*>TCG|data-sem-tooltip="Unavailable"/)
      both((m) => m.runtime.apply({ remove: [], add: [m.f.quad(m.f.namedNode(EX + 'named-kvm'), m.f.namedNode(NS.c + 'reason'), m.f.literal('Wird später unterstützt', 'de'))] }))
      // Disabling one in place (a presentation's own statement) disables it; and enabling it again.
      const off = (m: ReturnType<typeof mount>) => m.f.quad(m.f.namedNode(EX + 'named-hvf'), m.f.namedNode(NS.c + 'disabled'), m.f.literal('true', m.f.namedNode(NS.xsd + 'boolean')))
      const disabled = both((m) => m.runtime.apply({ remove: [], add: [off(m)] }))
      expect(disabled.html[2]).toMatch(/aria-disabled="true"/)
      both((m) => m.runtime.apply({ remove: [off(m)], add: [] }))
      sparql!.dispose()
      fn!.dispose()
    })
  }

  for (const prefer of ['sparql', 'function'] as const) {
    it(`is in its place, focusable, aria-disabled, its reason its tooltip and description (${prefer})`, () => {
      const m = mount('wat', prefer)
      const kvm = m.option('pick', 'KVM')
      expect(kvm.getAttribute('aria-disabled')).toBe('true')
      expect(kvm.hasAttribute('disabled')).toBe(false)
      expect(kvm.getAttribute('type')).toBe('button')
      expect(kvm.getAttribute('data-sem-tooltip')).toBe('KVM needs a Linux host')
      expect(kvm.getAttribute('aria-description')).toBe('KVM needs a Linux host')
      expect([...m.root('pick').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['TCG', 'HVF', 'KVM'])
      for (const name of ['TCG', 'HVF']) {
        expect(m.option('pick', name).hasAttribute('aria-disabled')).toBe(false)
        expect(m.option('pick', name).hasAttribute('data-sem-tooltip')).toBe(false)
      }
      // The other control over the same property offers KVM.
      expect(m.option('other', 'KVM').hasAttribute('aria-disabled')).toBe(false)
      // No reason: the phrase says it is unavailable.
      expect(m.option('named', 'TCG').getAttribute('data-sem-tooltip')).toBe('Unavailable')
      // The compact picker lists it, disabled.
      const picked = [...m.root('pick').querySelectorAll('option')]
      expect(picked.map((o) => [o.textContent, o.hasAttribute('disabled')])).toEqual([['TCG', false], ['HVF', false], ['KVM', true]])
      m.dispose()
    })

    it(`refuses it by click, by key and by the picker, in this control only (${prefer})`, () => {
      const m = mount('wat', prefer)
      m.click(m.option('pick', 'KVM'))
      expect(m.value()).toBe(EX + 'hvf')
      // The picker's change (c:Pick) refuses it too.
      m.bus.emit(NS.beh + 'Change', EX + 'pick', { value: EX + 'kvm' })
      expect(m.value()).toBe(EX + 'hvf')
      m.bus.emit(NS.beh + 'Change', EX + 'pick', { value: EX + 'tcg' })
      expect(m.value()).toBe(EX + 'tcg')
      // Arrow keys move onto it (it can say why) without choosing it, and on past it.
      m.press(m.option('pick', 'HVF'), 'ArrowRight')
      expect(m.option('pick', 'KVM').getAttribute('tabindex')).toBe('0')
      expect(m.value()).toBe(EX + 'tcg')
      m.press(m.option('pick', 'KVM'), 'ArrowRight')
      expect(m.value()).toBe(EX + 'tcg')
      expect(m.option('pick', 'TCG').getAttribute('tabindex')).toBe('0')
      // Another control over the same triple still chooses it.
      m.click(m.option('other', 'KVM'))
      expect(m.value()).toBe(EX + 'kvm')
      m.dispose()
    })

    it(`says in text that it is unavailable, and why (${prefer})`, () => {
      const m = mount('wat', prefer)
      const lines = m.seen().text
      expect(lines).toContain('Backend: ( ) TCG  (•) HVF  ( ) KVM (Unavailable: KVM needs a Linux host)')
      expect(lines).toContain('Any backend: ( ) TCG  (•) HVF  ( ) KVM')
      m.dispose()
    })

    it(`gives the reason, the label and the phrase in the viewer's language (${prefer})`, () => {
      const m = mount('wat', prefer, ['uk'])
      expect(m.option('named', 'KVM').getAttribute('data-sem-tooltip')).toBe('KVM потребує Linux')
      expect(m.option('named', 'TCG').getAttribute('data-sem-tooltip')).toBe('Недоступно')
      expect(m.option('named', '◆HVF від Apple')).toBeTruthy()
      m.dispose()
    })

    it(`shows another label, symbol and description where the control says so (${prefer})`, () => {
      const m = mount('wat', prefer)
      const hvf = m.option('named', '◆Apple HVF')
      expect(hvf.hasAttribute('aria-disabled')).toBe(false)
      expect(hvf.getAttribute('data-sem-tooltip')).toBe('Fast on a Mac')
      expect(hvf.getAttribute('aria-description')).toBe('Fast on a Mac')
      // Its own label elsewhere.
      expect(m.option('other', 'HVF')).toBeTruthy()
      expect(m.seen().text).toContain('Listed: ( ) TCG (Unavailable)  ( ) KVM (Unavailable: KVM needs a Linux host)  (•) Apple HVF')
      m.dispose()
    })
  }

  it('over a place the path carries, a disabled option is a plain button with no address', () => {
    const nav = `
@prefix ex: <${EX}> .
@prefix c: <https://semblance.dev/ns/component#> .
@prefix nav: <https://semblance.dev/ns/navigation#> .
ex:location a nav:Location ; nav:dimensions ( ex:dim ) .
ex:dim a nav:Dimension ; nav:subject ex:run ; nav:property ex:backend ; nav:carriedBy nav:Path .
`
    for (const prefer of ['sparql', 'function'] as const) {
      const store = loadStore('wat', graph, nav)
      const runtime = new Runtime(store)
      const screen = runtime.project({ modality: MOD.Screen, layers: [A11Y.Layer], prefer, name: 'screen', roots: [EX + 'page'] }, (e) => {
        throw e
      })
      const { document } = parseHTML('<!doctype html><html><body><div id="app"></div></body></html>')
      const dom = new DomRenderer(screen.index, document.getElementById('app')!, EX + 'page')
      dom.flush()
      const form = [...document.querySelectorAll('form')].find((e) => dom.keyOf(e) === `${EX}pick/~root`)!
      const button = (name: string) => [...form.querySelectorAll('button')].find((b) => b.textContent === name)!
      expect(button('TCG').getAttribute('type')).toBe('submit')
      expect(button('TCG').hasAttribute('formaction')).toBe(true)
      expect(button('KVM').getAttribute('type')).toBe('button')
      expect(button('KVM').hasAttribute('formaction')).toBe(false)
      runtime.dispose()
    }
  })

  it('dims a disabled button option in the default theme and keeps it out of the hover of every theme', () => {
    const css = compileStyles(loadStore('wat', graph))
    const rule = css.split('\n').find((l) => l.includes('[data-sem-c="segmented"] button[aria-disabled=true]'))
    expect(rule).toMatch(/cursor: not-allowed; opacity: 0\.45;/)
    for (const slug of ['chips', 'nav-list', 'theme-switcher']) expect(rule).toContain(`[data-sem-c="${slug}"] button[aria-disabled=true]`)
    // No theme lights it up on hover: every hover of a segmented, nav list or chips option leaves it out.
    const hovers = css.split('\n').filter((l) => /(segmented|theme-switcher|nav-list|chips)"?\]? button[^,{]*:hover/.test(l))
    expect(hovers.length).toBeGreaterThan(0)
    for (const line of hovers)
      for (const sel of line.split('{')[0]!.split(/,(?![^(]*\))/))
        if (/(segmented|nav-list|chips)"?\]? button/.test(sel) && sel.includes(':hover') && !sel.includes('emphasis=ghost')) expect(sel).toMatch(/:not\(\[aria-disabled=true\]\)|:not\(:disabled, \[aria-disabled=true\]\)/)
  })
})

describe('every chooser presents its options the same way', () => {
  for (const prefer of ['sparql', 'function'] as const) {
    it(`c:Choice: another label, a disabled option with its reason as title, refused (${prefer})`, () => {
      const m = mount('wat', prefer)
      const options = [...m.root('choose').querySelectorAll('option')]
      expect(options.map((o) => [o.textContent, o.hasAttribute('disabled'), o.getAttribute('title')])).toEqual([
        ['TCG (emulated)', false, 'Slow'],
        ['HVF', false, null],
        ['KVM', true, 'KVM needs a Linux host'],
      ])
      m.bus.emit(NS.beh + 'Change', EX + 'choose', { value: EX + 'kvm' })
      expect(m.value()).toBe(EX + 'hvf')
      m.bus.emit(NS.beh + 'Change', EX + 'choose', { value: EX + 'tcg' })
      expect(m.value()).toBe(EX + 'tcg')
      expect(m.seen().text).toContain('Choice: TCG (emulated) ▾')
      m.dispose()
    })

    it(`c:RadioGroup: a disabled radio with its reason as its note, a description, a tooltip, refused (${prefer})`, () => {
      const m = mount('wat', prefer)
      const rows = [...m.root('radios').querySelectorAll('label.sem-radio')]
      const row = (name: string) => rows.find((r) => r.querySelector('.sem-option-label')!.textContent === name)!
      expect(row('KVM').querySelector('input')!.hasAttribute('disabled')).toBe(true)
      expect(row('KVM').querySelector('.sem-option-note')!.textContent).toBe('KVM needs a Linux host')
      expect(row('HVF').querySelector('input')!.hasAttribute('disabled')).toBe(false)
      expect(row('TCG').querySelector('.sem-option-note')!.textContent).toBe('Emulated, slow')
      expect(row('TCG').getAttribute('data-sem-tooltip')).toBe('Software')
      m.bus.emit(NS.beh + 'Change', EX + 'radios', { value: EX + 'kvm' })
      expect(m.value()).toBe(EX + 'hvf')
      expect(m.seen().text).toContain('Radios: ( ) TCG  (•) HVF  ( ) KVM (Unavailable: KVM needs a Linux host)')
      m.dispose()
    })

    it(`c:Chips: a disabled chip, focusable, with its reason; another label; refused on and off (${prefer})`, () => {
      const m = mount('wat', prefer)
      const chip = (name: string) => [...m.root('chips').querySelectorAll('button')].find((b) => b.textContent === name)!
      expect(chip('GPU').getAttribute('aria-disabled')).toBe('true')
      expect(chip('GPU').hasAttribute('disabled')).toBe(false)
      expect(chip('GPU').getAttribute('data-sem-tooltip')).toBe('No GPU passthrough')
      expect(chip('USB devices').hasAttribute('aria-disabled')).toBe(false)
      m.click(chip('GPU'))
      expect(m.features()).toEqual([EX + 'net'])
      m.click(chip('USB devices'))
      expect(m.features()).toEqual([EX + 'net', EX + 'usb'])
      // Written elsewhere, a disabled value is shown on, and is not taken off by a click either.
      m.runtime.apply({ remove: [], add: [m.f.quad(m.f.namedNode(EX + 'run'), m.f.namedNode(EX + 'features'), m.f.namedNode(EX + 'gpu'))] })
      m.click(chip('GPU'))
      expect(m.features()).toEqual([EX + 'gpu', EX + 'net', EX + 'usb'])
      expect(m.seen().text).toContain('Features: [x] GPU (Unavailable: No GPU passthrough)  [x] Network  [x] USB devices')
      m.dispose()
    })
  }
})
