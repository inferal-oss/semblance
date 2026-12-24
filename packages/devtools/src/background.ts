// The service worker: it has chrome.debugger, which the panel has not. It searches a tab when the
// panel asks (find.ts), attached only for as long as that takes.
import { DEVTOOLS_PROTOCOL } from '../../../src/devtools.ts'
import { extension } from './chrome.ts'
import { find } from './find.ts'

const chrome = extension()

async function search(tabId: number): Promise<number> {
  await chrome.debugger.attach({ tabId }, '1.3')
  try {
    return await find((method, params) => chrome.debugger.sendCommand({ tabId }, method, params), DEVTOOLS_PROTOCOL)
  } finally {
    await chrome.debugger.detach({ tabId })
  }
}

chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  const tabId = (message as { find?: number }).find
  if (tabId === undefined) return
  search(tabId).then(
    (found) => answer({ found }),
    (e: unknown) => answer({ found: 0, failure: e instanceof Error ? e.message : String(e) }),
  )
  return true
})
