// The part of Chrome's DevTools extension API the panel uses.
export interface ChromeDevtools {
  inspectedWindow: { eval(expression: string, done: (result: unknown, failure?: { isError?: boolean; description?: string; isException?: boolean; value?: string }) => void): void }
  panels: {
    create(title: string, icon: string, page: string): void
    elements: { onSelectionChanged: { addListener(fn: () => void): void } }
  }
}

/** The API, in a page of the extension; undefined in an ordinary one (the panel opened beside a page of its own). */
export const devtools = (): ChromeDevtools | undefined => (globalThis as { chrome?: { devtools?: ChromeDevtools } }).chrome?.devtools
