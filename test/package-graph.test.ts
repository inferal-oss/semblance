// The pack check's reading of a package (scripts/package-graph.ts, #624): what its modules import at
// run time, whether its manifest provides each, and what each entry exports. The package here is
// made up to hold each case the 0.1.0 review found or could have: a devDependency reached from an
// entry (`build --single`, #605), an optional peer loaded eagerly, and one only behind an import().
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { analyse, entries, type PackageManifest, resolveConditions, unprovided } from '../scripts/package-graph.ts'

const dir = mkdtempSync(join(tmpdir(), 'semblance-package-graph-'))
const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), text)
}
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const manifest: PackageManifest = {
  name: 'pkg',
  exports: {
    '.': { types: './lib/index.d.ts', default: './lib/index.js' },
    './views': { node: { types: './lib/node.d.ts', default: './lib/node.js' }, types: './lib/web.d.ts', default: './lib/web.js' },
    './data/*': './lib/data/*',
  },
  bin: { pkg: 'bin/pkg.mjs' },
  dependencies: { dep: '1' },
  peerDependencies: { peer: '1', optional: '1' },
  peerDependenciesMeta: { optional: { optional: true } },
}
write('lib/index.js', "import { a } from './a.js'\nimport 'node:fs'\nimport 'path'\nexport const one = a\nexport function two() { return import('./lazy.js') }\n")
write('lib/a.js', "import dep from 'dep'\nimport { b } from 'peer/sub'\nexport const a = dep + b\n")
write('lib/lazy.js', "export * from 'optional'\n")
write('lib/node.js', "export const openStore = 1\n")
write('lib/web.js', "export const openStore = 1, addEngine = 2\n")
write('lib/eager.js', "import 'optional'\nexport {}\n")
write('lib/build.js', "import single from 'devonly'\nexport default single\n")
write('bin/pkg.mjs', "await import(new URL('../lib/build.js', import.meta.url).href)\n")

describe('a package as the pack check reads it', () => {
  it('names each package its modules import, and whether an import() reaches it', async () => {
    const { uses } = await analyse(dir, ['lib/index.js', 'lib/node.js', 'lib/web.js', 'bin/pkg.mjs'])
    expect(uses.map((u) => [u.from, u.package, u.dynamic, u.eager]).sort()).toEqual([
      ['lib/a.js', 'dep', false, true],
      ['lib/a.js', 'peer', false, true],
      ['lib/lazy.js', 'optional', false, false],
    ])
  })

  it('reads every module it ships, so a build reached by a computed import() is covered', async () => {
    const { uses } = await analyse(dir, ['lib/index.js', 'lib/build.js', 'lib/eager.js', 'bin/pkg.mjs'])
    const problems = uses.map((u) => unprovided(manifest, u)).filter(Boolean)
    expect(problems).toEqual(
      expect.arrayContaining([
        'lib/build.js imports devonly, which pkg does not depend on',
        expect.stringContaining('lib/eager.js loads with an entry and imports the optional peer optional statically'),
      ]),
    )
    expect(problems).toHaveLength(2)
  })

  it('resolves each export per condition, and reads what each entry exports', async () => {
    expect(resolveConditions(manifest.exports!['./views'], ['node', 'import'])).toBe('./lib/node.js')
    expect(resolveConditions(manifest.exports!['./views'], ['import', 'browser'])).toBe('./lib/web.js')
    expect(resolveConditions(manifest.exports!['./views'], ['types', 'node', 'import'])).toBe('./lib/node.d.ts')
    const list = entries(manifest).map((e) => `${e.key} ${e.condition} ${e.file} ${e.types ?? '-'}`)
    expect(list).toEqual([
      '. node ./lib/index.js ./lib/index.d.ts',
      '. default ./lib/index.js ./lib/index.d.ts',
      './views node ./lib/node.js ./lib/node.d.ts',
      './views default ./lib/web.js ./lib/web.d.ts',
      'bin bin/pkg.mjs node bin/pkg.mjs -',
    ])
    const { exports } = await analyse(dir, ['lib/index.js', 'lib/node.js', 'lib/web.js'])
    expect(exports.get('lib/index.js')).toEqual(['one', 'two'])
    expect(exports.get('lib/node.js')).toEqual(['openStore'])
    expect(exports.get('lib/web.js')?.sort()).toEqual(['addEngine', 'openStore'])
  })
})
