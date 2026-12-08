// Hosting (#602): what `semblance serve`, `semblance build` and the server helpers do when a request,
// a render or a worker goes wrong. A malformed address is refused, a client never sees a stack, a
// build worker that dies fails the build, every runtime is disposed whatever throws, a page that did
// not render cleanly is not served as one that did, the policy goes out as a header, and no page is
// written outside the build's directory.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createHandler, inWorker, listen, pageFile, type PagesJob } from '../src/node/site.ts'
import { loadStore } from '../src/node/load.ts'
import { Runtime } from '../src/runtime.ts'
import { completeSource } from '../src/sandbox.ts'
import { inlineScriptHashes } from '../src/server/csp.ts'
import { renderToString } from '../src/server/render.ts'
import type { Site } from '../src/server/site.ts'
import { renderToStream } from '../src/server/stream.ts'

const HELLO_ROOT = 'https://example.org/hello#page'
const helloGraphs = ['tally.ttl', 'app.ttl'].map((f) => readFileSync(new URL(`../examples/hello/${f}`, import.meta.url), 'utf8'))
const hello = (more: Partial<Site> = {}): Site => ({ root: HELLO_ROOT, graphs: () => helloGraphs, ...more })

/** A component whose rendering gives its element two titles: rendered, with an error (Rendered.errors). */
const BAD = 'https://example.org/bad#'
const bad = completeSource(`@prefix ex: <${BAD}> .
ex:Bad a owl:Class ; rdfs:subClassOf sem:Component ; sem:slug "ex-bad" .
ex:BadRendering a sem:Rendering ; sem:targets ex:Bad ; sem:stratum 0 .
ex:BadRendering-sparql a sem:Rule ; sem:implements ex:BadRendering ; sem:construct """
PREFIX ex: <${BAD}>
CONSTRUCT { ?root a rdfhtml:Div ; sem:renders $this ; rdfhtml:attribute ?a , ?b .
  ?a a rdfhtml:Attribute ; rdfhtml:attributeName "title" ; rdfhtml:attributeValue "one" .
  ?b a rdfhtml:Attribute ; rdfhtml:attributeName "title" ; rdfhtml:attributeValue "two" . }
WHERE { $this a ex:Bad . BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root) BIND(IRI(CONCAT(STR($this), "/~a")) AS ?a) BIND(IRI(CONCAT(STR($this), "/~b")) AS ?b) }""" .
ex:it a ex:Bad .
`)

const TEMPLATE = '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><div id="app"></div></body></html>'
const dirs: string[] = []
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
/** A built client: its template, a script, and a directory whose name has an extension (not a file to serve). */
function assets(): string {
  const dir = tempDir('semblance-hosting-')
  writeFileSync(join(dir, 'index.html'), TEMPLATE)
  writeFileSync(join(dir, 'app.js'), 'export {}')
  mkdirSync(join(dir, 'chunks.js'))
  return dir
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
afterEach(() => void vi.restoreAllMocks())

const get = (handler: (r: Request) => Promise<Response>, path: string) => handler(new Request('http://localhost' + path))

describe('the request handler', () => {
  it('answers a malformed address 400, and a directory named like a file as an address', async () => {
    const handler = createHandler({ site: hello(), assets: assets() })
    const malformed = await get(handler, '/%ff')
    expect(malformed.status).toBe(400)
    expect(await malformed.text()).toBe('Bad Request')
    expect((await get(handler, '/app.js')).status).toBe(200)
    expect((await get(handler, '/chunks.js')).status).toBe(404)
  })

  it('answers 500 without a stack when a render throws, and says why on the server', async () => {
    const heard: unknown[] = []
    const site = hello({ prepare: () => { throw new Error('secret /Users/someone/app.ts') } })
    const res = await get(createHandler({ site, assets: assets(), onError: (e) => heard.push(e) }), '/')
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Internal Server Error')
    expect(heard.map(String).join()).toMatch(/secret/)
  })

  it('answers 500 for a page that did not render cleanly (Rendered.errors)', async () => {
    const heard: unknown[] = []
    const site: Site = { root: BAD + 'it', graphs: () => [bad] }
    const res = await get(createHandler({ site, assets: assets(), onError: (e) => heard.push(e) }), '/')
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Internal Server Error')
    expect(String(heard[0])).toMatch(/conflicting values for title/)
  })

  it('renders the stylesheet once for requests that arrive together, and disposes that runtime', async () => {
    let loads = 0
    const handler = createHandler({ site: hello({ setup: () => void loads++ }), assets: assets() })
    const dispose = vi.spyOn(Runtime.prototype, 'dispose')
    const [a, b] = await Promise.all([get(handler, '/semblance.css'), get(handler, '/semblance.css')])
    expect(loads).toBe(1)
    expect(dispose).toHaveBeenCalledTimes(1)
    const css = await a.text()
    expect(css.length).toBeGreaterThan(100)
    expect(await b.text()).toBe(css)
    expect(await (await get(handler, '/semblance.css')).text()).toBe(css)
    expect(loads).toBe(1)
  })

  it('disposes the runtime of every page it renders', async () => {
    const handler = createHandler({ site: hello(), assets: assets() })
    const made = vi.spyOn(Runtime.prototype, 'project')
    const dispose = vi.spyOn(Runtime.prototype, 'dispose')
    expect((await get(handler, '/')).status).toBe(200)
    expect(made).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('sends the Content-Security-Policy as a header too, with frame-ancestors and the page’s hashes', async () => {
    const res = await get(createHandler({ site: hello({ csp: { report: '/csp-report' } }), assets: assets() }), '/')
    expect(res.status).toBe(200)
    const header = res.headers.get('content-security-policy')!
    expect(header).toContain("frame-ancestors 'self'")
    expect(header).toContain('report-uri /csp-report')
    const page = await res.text()
    const hashes = inlineScriptHashes(page)
    expect(hashes.length).toBeGreaterThan(2)
    for (const hash of hashes) expect(header).toContain(hash)
    // And in the page, without what a meta cannot carry.
    expect(page).toContain('<meta http-equiv="Content-Security-Policy"')
    // A site without one sends none.
    expect((await get(createHandler({ site: hello(), assets: assets() }), '/')).headers.get('content-security-policy')).toBeNull()
  })
})

describe('listen', () => {
  it('answers 500 with no stack when the handler throws, and logs it on the server', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const server = await listen(async () => { throw new Error('at /Users/someone/secret.ts:1') }, 0)
    try {
      const { port } = server.address() as import('node:net').AddressInfo
      const res = await fetch(`http://localhost:${port}/`)
      expect(res.status).toBe(500)
      expect(await res.text()).toBe('Internal Server Error')
      expect(String(error.mock.calls[0]?.[0])).toMatch(/secret/)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })
})

describe('rendering on a server', () => {
  it('gives the caller the errors of the rendering (Rendered.errors), not only the console', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await renderToString({ store: loadStore('wat', bad), root: BAD + 'it' })
    r.runtime.dispose()
    expect(r.errors.map((e) => e.message)).toEqual([expect.stringMatching(/conflicting values for title: "one" vs "two"/)])
    expect(r.html).toContain('data-sem-c="ex-bad"')
    expect(error).not.toHaveBeenCalled()
  })

  it('disposes the runtime when serializing throws', async () => {
    const dispose = vi.spyOn(Runtime.prototype, 'dispose')
    const hosts = () => { throw new Error('the host library failed') }
    await expect(renderToString({ store: loadStore('wat', ...helloGraphs), root: HELLO_ROOT, hosts })).rejects.toThrow(/host library failed/)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('cuts a stream that fails after its head, says why, and disposes the runtime', async () => {
    const dispose = vi.spyOn(Runtime.prototype, 'dispose')
    const heard: Error[] = []
    const statuses: number[] = []
    const hosts = () => { throw new Error('the host library failed') }
    const stream = renderToStream({ store: loadStore('wat', ...helloGraphs), root: HELLO_ROOT, url: '/', template: TEMPLATE, hosts, onStatus: (s) => statuses.push(s), onError: (e) => heard.push(e) })
    const reader = stream.getReader()
    const head = await reader.read()
    expect(new TextDecoder().decode(head.value)).toContain('<div id="app"')
    await expect(reader.read()).rejects.toThrow(/host library failed/)
    expect(statuses).toEqual([200])
    expect(heard.map((e) => e.message)).toEqual(['the host library failed'])
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('tells a stream’s caller of a page that did not render cleanly', async () => {
    const heard: Error[] = []
    const text = await new Response(renderToStream({ store: loadStore('wat', bad), root: BAD + 'it', template: TEMPLATE, onError: (e) => heard.push(e) })).text()
    expect(text).toContain('</html>')
    expect(heard.map((e) => e.message)).toEqual([expect.stringMatching(/conflicting values for title/)])
  })
})

describe('the static build', () => {
  it('refuses a route with a segment . or .., and writes every page under its directory', () => {
    expect(pageFile('/out', '/', '/docs/rules/')).toBe(join('/out', 'docs', 'rules', 'index.html'))
    expect(pageFile('/out', '/', '/')).toBe(join('/out', 'index.html'))
    expect(() => pageFile('/out', '/', '/docs/../../etc/')).toThrow(/segment "\.\."/)
    expect(() => pageFile('/out', '/', '/./')).toThrow(/segment "\."/)
    expect(() => pageFile('/out', '/app/', '/..')).toThrow(/segment "\.\."/)
  })

  const job: PagesJob = { config: '', outDir: '', template: '', head: '', single: false, base: '/', routes: [], styles: false }
  const worker = (body: string) => {
    const file = join(tempDir('semblance-worker-'), 'worker.mjs')
    writeFileSync(file, body)
    return file
  }

  it('fails when a render worker is killed before it reports, naming the signal', async () => {
    await expect(inWorker(job, worker(`process.once('message', () => process.kill(process.pid, 'SIGKILL'))`))).rejects.toThrow(/killed by SIGKILL/)
  })

  it('fails when a render worker exits without a word', async () => {
    await expect(inWorker(job, worker(`process.once('message', () => process.exit(0))`))).rejects.toThrow(/exited with code 0 before it reported/)
    await expect(inWorker(job, worker(`process.once('message', () => process.exit(3))`))).rejects.toThrow(/exited with code 3/)
  })

  it('takes what a worker reports', async () => {
    await expect(inWorker(job, worker(`process.once('message', () => process.send({ ok: true, bytes: 5, graphs: {} }))`))).resolves.toEqual({ bytes: 5, css: undefined, graphs: {} })
    await expect(inWorker(job, worker(`process.once('message', () => process.send({ ok: false, error: 'no site' }))`))).rejects.toThrow('no site')
  })
})
