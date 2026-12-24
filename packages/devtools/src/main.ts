// The panel's page: a Semblance app over a graph of its own, polling the inspected page.
import { mount } from '../../../src/web/mount.ts'
import { devtools, extension } from './chrome.ts'
import { Connection, inspectedWindow } from './connection.ts'
import { Panel } from './panel.ts'
import workbench from '../../../demo/gallery/_workbench.ttl?raw'
import graph from './panel.ttl?raw'

const POLL_MS = 250

const api = devtools()
if (!api) throw new Error('the panel runs in DevTools')
let wake = () => {}
const app = await mount(document.getElementById('app')!, { root: 'https://semblance.dev/ns/devtools#panel', graphs: [graph, workbench], retention: { storage: false }, onHandled: () => wake() })
const panel = new Panel(app, new Connection(inspectedWindow(api)), async () => {
  // Only the service worker has chrome.debugger.
  const answer = (await extension().runtime.sendMessage({ find: api.inspectedWindow.tabId })) as { found: number; failure?: string }
  if (answer.failure) throw new Error(answer.failure)
  return answer.found
})

// One question at a time: each step waits for the last, whoever asks for it.
let last: Promise<unknown> = Promise.resolve()
const next = (what: () => Promise<void>) => (last = last.then(what).catch((e) => console.warn('[semblance devtools]', e)))
wake = () => void next(async () => {
  await panel.search()
  await panel.act()
  await panel.step()
  app.flush()
})
api.panels.elements.onSelectionChanged.addListener(() => void next(() => panel.fromElements()))
const poll = () => void next(() => panel.step()).then(() => setTimeout(poll, POLL_MS))
poll()
