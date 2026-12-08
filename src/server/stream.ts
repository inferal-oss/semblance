// A rendered document as a stream: the head goes out as soon as the address is read (the
// stylesheet and the preloads in it start loading), the root's HTML once the projection is done.
// The projection is the cost (rules); serializing is a small part, so this is the streaming that
// pays: the browser fetches the client's files while the server runs the rules.
import { documentParts, type DocumentOptions } from './document.ts'
import { authoredBox, project, readyToRender, type RenderOptions } from './render.ts'

export interface StreamOptions extends RenderOptions, Omit<DocumentOptions, 'stylesheet'> {
  /** The template: the client build's index.html (with an empty mount element). */
  template: string
  /** The stylesheet to link (the CSS is not inline in a stream: it is known only after the head). */
  stylesheet?: { href: string } | 'none'
  /** Hear the response status once known (before the first chunk). */
  onStatus?: (status: number) => void
  /**
   * Hear what went wrong once the head (and the status) went out: each error of the rendering
   * (Rendered.errors: the rest of the page is sent, rendered as far as it could be), or the failure
   * that cut the stream. By default console.error.
   */
  onError?: (e: Error) => void
}

/**
 * Render `root` at `url` into `template`, as a stream of UTF-8 chunks. A failure before the head
 * errors the stream before its first chunk (a server can still answer 500). One after it (the
 * status is out) cuts the stream: the response ends without the rest of the document, so the
 * browser and any proxy see an incomplete response, not a page that worked; `onError` hears why.
 */
export function renderToStream(opts: StreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const onError = opts.onError ?? ((e: Error) => console.error(e))
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let headSent = false
      try {
        const ready = await readyToRender(opts)
        const [before, after] = documentParts(opts.template, { lang: ready.lang, dir: ready.dir, remembered: ready.remembered, box: authoredBox(opts) }, { ...opts, stylesheet: opts.stylesheet ?? 'none' })
        opts.onStatus?.(ready.status)
        controller.enqueue(encoder.encode(before))
        headSent = true
        // Let the head reach the client before the rules run.
        await new Promise((r) => setTimeout(r, 0))
        // (A projection that throws disposes its runtime.)
        const { html, runtime, errors } = project({ ...opts, styles: false }, ready.languages)
        try {
          for (const e of errors) onError(e)
          controller.enqueue(encoder.encode(html + after))
        } finally {
          runtime.dispose()
        }
        controller.close()
      } catch (e) {
        if (headSent) onError(e as Error)
        controller.error(e)
      }
    },
  })
}
