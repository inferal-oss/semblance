import { readFileSync } from 'node:fs'
import { defineSite } from '@semblance-dev/semblance/node'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

export default defineSite({
  root: 'https://example.org/app#page',
  graphs: () => [read('data.ttl'), read('app.ttl')],
  subset: true,
})
