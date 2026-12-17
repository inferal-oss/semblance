// Pictures of built apps, to look at what the scores cannot say.
//
//   npx tsx bench/agents/shot.ts <out directory> <run directory> ...
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { launch } from '../../scripts/cdp.ts'

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' }
const [out, ...runs] = process.argv.slice(2).map((p) => resolve(p))
mkdirSync(out!, { recursive: true })
let dist = ''
const server = createServer((req, res) => {
  const path = join(dist, new URL(req.url!, 'http://x').pathname)
  const file = extname(path) && existsSync(path) ? path : join(dist, 'index.html')
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
})
await new Promise<void>((ok) => server.listen(0, 'localhost', ok))
const port = (server.address() as { port: number }).port
const { cdp, stop } = await launch()
await cdp.send('Page.enable')
for (const run of runs) {
  dist = join(run, 'dist')
  if (!existsSync(join(dist, 'index.html'))) {
    console.log(`${basename(run)}: not built`)
    continue
  }
  for (const [name, width, height] of [['wide', 1360, 1000], ['phone', 390, 844]] as const) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await cdp.send('Page.navigate', { url: `http://localhost:${port}/?${basename(run)}-${name}` })
    await new Promise((ok) => setTimeout(ok, 4000))
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(out!, `${basename(run)}-${name}.png`), Buffer.from(data, 'base64'))
  }
  console.log(basename(run))
}
stop()
server.close()
