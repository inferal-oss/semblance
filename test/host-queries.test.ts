import { parseHTML } from 'linkedom'
import { afterEach, describe, expect, it } from 'vitest'
import { ManualClock } from '../src/behaviour/clock.ts'
import { found } from '../src/web/found.ts'
import { attachLightboxes, type LightboxHost } from '../src/web/lightbox.ts'
import { attachSnaps, type SnapHost } from '../src/web/snap.ts'
import { trackFocus } from './focus.ts'
import { mountShell } from './harness.ts'

// Host effects act on what a change added, not on the whole page (#608): after they attach, a change
// costs no search of the host, however large it is.

const UI = 'https://semblance.dev/demo#'

/** Count the searches of `el` itself (querySelector, querySelectorAll), not of its descendants. */
function countSearches(el: Element) {
  const counts = { all: 0 }
  for (const name of ['querySelector', 'querySelectorAll'] as const) {
    const own = el[name].bind(el) as (s: string) => unknown
    Object.defineProperty(el, name, { configurable: true, value: (s: string) => (counts.all++, own(s)) })
  }
  return counts
}

const effects: (SnapHost | LightboxHost)[] = []
afterEach(() => {
  for (const e of effects.splice(0)) e.dispose()
})

function page() {
  const items = Array.from({ length: 2000 }, (_, i) => `<p>row ${i}</p>`).join('')
  const { document, window } = parseHTML(`<!doctype html><html><body><main id="app"><section>${items}</section>
<div class="sem-stage"><div data-sem-snap>
<figure data-sem-current><img data-sem-origin="g-1-img" src="a.png"></figure><figure><img data-sem-origin="g-2-img" src="b.png"></figure>
</div></div></main></body></html>`)
  const frames: (() => void)[] = []
  Object.assign(window, {
    requestAnimationFrame: (f: () => void) => frames.push(f),
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ getPropertyValue: () => '', direction: 'ltr' }),
  })
  // A layout: everything has a box, so effects look at it.
  const proto = window.Element.prototype as unknown as Record<string, unknown>
  proto.getClientRects ??= () => [{}]
  proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 })
  proto.scrollBy ??= () => {}
  proto.animate ??= () => ({ finished: Promise.resolve() })
  proto.getAnimations ??= () => []
  const host = document.getElementById('app')!
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 0))
    for (const f of frames.splice(0)) f()
  }
  return { document, window, host, settle }
}

describe('host effects look at what was added (#608)', () => {
  it('snaps and lightboxes search the host once, when they attach', async () => {
    const { document, host, settle } = page()
    effects.push(attachSnaps(host), attachLightboxes(host))
    await settle()
    const section = host.querySelector('section')!
    const [a, b] = [...host.querySelectorAll('figure')]
    const searches = countSearches(host)
    // Changes elsewhere on the page, and in the track: none searches the host.
    for (let i = 0; i < 5; i++) {
      section.append(document.createElement('p'))
      section.firstElementChild!.remove()
      await settle()
    }
    a!.removeAttribute('data-sem-current'), b!.setAttribute('data-sem-current', '')
    await settle()
    // A new track, and a new frame in it, are found as they come.
    const track = document.createElement('div')
    track.setAttribute('data-sem-snap', '')
    track.innerHTML = '<figure data-sem-current><img data-sem-origin="h-1-img" src="c.png"></figure>'
    host.append(track)
    await settle()
    expect(searches.all).toBe(0)
  })

  it('finds elements as they are added, by attribute too, and forgets those that left', async () => {
    const { document, host, window } = page()
    const tracks = found(host, '[data-sem-snap]')
    expect(tracks.live()).toHaveLength(1)
    const seen: MutationRecord[][] = []
    const observer = new window.MutationObserver((records: MutationRecord[]) => void seen.push(records))
    observer.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-sem-snap'] })
    const wrap = document.createElement('div')
    wrap.innerHTML = '<div><div data-sem-snap id="nested"></div></div>'
    host.append(wrap)
    const later = host.querySelector('section')!
    later.setAttribute('data-sem-snap', '')
    await new Promise((r) => setTimeout(r, 0))
    for (const records of seen.splice(0)) tracks.take(records)
    expect(tracks.live().map((t) => t.id || t.localName).sort()).toEqual(['div', 'nested', 'section'])
    wrap.remove()
    expect(tracks.live().map((t) => t.id || t.localName).sort()).toEqual(['div', 'section'])
    observer.disconnect()
  })

  it('Tab in a modal dialog searches the dialog, not the app', () => {
    // A clock of the test's own: nothing comes due after it ends.
    const h = mountShell(5, 'oxigraph', 'sparql', new ManualClock())
    trackFocus(h.window, h.document)
    const f = h.store.factory
    h.showPage('Components')
    const app = f.namedNode(UI + 'app')
    const group = f.namedNode(UI + 'galleryGroup')
    h.runtime.apply({ remove: h.store.match(app, group, null), add: [f.quad(app, group, f.namedNode(UI + 'GroupOverlays'))] })
    h.shell.flush()
    const root = (local: string) => [...h.document.querySelectorAll('*')].find((el) => h.shell.keyOf(el) === `${UI}${local}/~root`) as HTMLElement
    h.fire(root('ov-open-dialog'), 'click')
    const panel = root('ov-dialog').querySelector('[aria-modal=true]') as HTMLElement
    const controls = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')]
    controls.at(-1)!.focus()
    const searches = countSearches(h.shell.host)
    const tab = new h.window.Event('keydown', { bubbles: true, cancelable: true })
    Object.defineProperty(tab, 'key', { value: 'Tab' })
    h.document.activeElement!.dispatchEvent(tab)
    // Round to the dialog's first control, found in the dialog alone.
    expect(tab.defaultPrevented).toBe(true)
    expect(panel.contains(h.document.activeElement)).toBe(true)
    expect(searches.all).toBe(0)
  })
})
