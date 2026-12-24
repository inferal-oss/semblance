// The part of Chrome's DevTools extension API the panel uses.
export interface ChromeDevtools {
  inspectedWindow: { tabId: number; eval(expression: string, done: (result: unknown, failure?: { isError?: boolean; description?: string; isException?: boolean; value?: string }) => void): void }
  panels: {
    create(title: string, icon: string, page: string): void
    elements: { onSelectionChanged: { addListener(fn: () => void): void } }
  }
}

/** What the service worker uses, and the panel to ask it. */
export interface ChromeExtension {
  runtime: {
    lastError?: { message?: string }
    sendMessage(message: unknown): Promise<unknown>
    onMessage: { addListener(fn: (message: unknown, sender: unknown, answer: (value: unknown) => void) => boolean | void): void }
  }
  debugger: {
    attach(target: { tabId: number }, version: string): Promise<void>
    detach(target: { tabId: number }): Promise<void>
    sendCommand(target: { tabId: number }, method: string, params?: object): Promise<unknown>
  }
}
export const extension = (): ChromeExtension => (globalThis as unknown as { chrome: ChromeExtension }).chrome

/** The API, in a page of the extension; undefined in an ordinary one (the panel opened beside a page of its own). */
export const devtools = (): ChromeDevtools | undefined => (globalThis as { chrome?: { devtools?: ChromeDevtools } }).chrome?.devtools
