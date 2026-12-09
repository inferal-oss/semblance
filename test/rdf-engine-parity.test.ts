// The WAT and Rust builds of Semblance's engine match one to one (#13): the same W3C failures,
// the same results on Semblance's own queries over the site's graph, interpreted and compiled, and
// the same Jelly bytes and statements (#433).
// Results are compared by term (blank nodes as one: they are fresh per run), never by id.
import { existsSync, readFileSync } from 'node:fs'
import type { Term as RdfTerm } from '@rdfjs/types'
import { Parser } from 'n3'
import { describe, expect, it } from 'vitest'
import '../src/behaviour/events.ts'
import { SPARQL_PREFIXES } from '../src/ns.ts'
import { DEFAULT_GRAPH, Engine, EngineError, Form, Format, Kind, type Query } from '../rdf-engine/host/engine.ts'
import { semblanceQueries } from '../rdf-engine/host/parse-check.ts'
import { type EngineStore, engineStoreHooks } from '../rdf-engine/host/store.ts'
import { frames } from '../src/jelly/decode.ts'
import { delimit, JellyWriter } from '../src/jelly/encode.ts'
import { mountShell } from './harness.ts'

const KINDS = ['rust', 'wat'] as const
const wasm = (k: string) => new URL(`../rdf-engine/build/${k}.wasm`, import.meta.url)
const built = KINDS.every((k) => existsSync(wasm(k)))

describe('W3C conformance results', () => {
  const results = (k: string) => JSON.parse(readFileSync(new URL(`../rdf-engine/conformance/results/${k}.json`, import.meta.url), 'utf8'))
  const [rust, wat] = KINDS.map(results)

  it('list the same failing tests for both builds', () => {
    expect(Object.keys(wat.failing).sort()).toEqual(Object.keys(rust.failing).sort())
  })

  it('count the same per suite, against the same rdf-tests commit', () => {
    expect(wat.rdfTests).toBe(rust.rdfTests)
    expect(wat.summary).toEqual(rust.summary)
    expect([...wat.spelling].sort()).toEqual([...rust.spelling].sort())
  })
})

/** A term of `e` as text, the same in every build. */
function termText(e: Engine, id: number): string {
  if (!id) return '-'
  switch (e.kind(id)) {
    case Kind.Iri:
      return `<${e.value(id)}>`
    case Kind.BlankNode:
      return '_'
    case Kind.Literal: {
      const lang = e.lang(id)
      return JSON.stringify(e.value(id)) + (lang ? `@${lang}--${e.direction(id)}` : `^^${e.value(e.datatype(id))}`)
    }
    case Kind.Triple:
      return `<<${e.tripleParts(id).map((p) => termText(e, p)).join(' ')}>>`
    case Kind.DefaultGraph:
      return 'DEFAULT'
    default:
      return `?${e.kind(id)}`
  }
}

/** Term `id` of `from`, interned in `to` (blank nodes by label). */
function transfer(from: Engine, to: Engine, id: number, memo: Map<number, number>): number {
  let t = memo.get(id)
  if (t !== undefined) return t
  switch (from.kind(id)) {
    case Kind.Iri:
      t = to.iri(from.value(id))
      break
    case Kind.BlankNode:
      t = to.bnode(from.value(id))
      break
    case Kind.Literal: {
      const lang = from.lang(id)
      t = lang ? to.langLiteral(from.value(id), lang, from.direction(id)) : to.literal(from.value(id), transfer(from, to, from.datatype(id), memo))
      break
    }
    case Kind.Triple: {
      const [s, p, o] = from.tripleParts(id)
      t = to.triple(transfer(from, to, s, memo), transfer(from, to, p, memo), transfer(from, to, o, memo))
      break
    }
    default:
      t = DEFAULT_GRAPH
  }
  memo.set(id, t)
  return t
}

/** A run's results as sorted text rows; 'error: …' when it fails, undefined when it ran out of steps. */
function results(e: Engine, q: Query, graphs: number[], compiled: boolean, throwOnError = false): string | undefined {
  try {
    if (compiled && q.compile() !== null) return 'declined'
    const r = q.run(graphs)
    if (r.form === Form.Ask) return String(r.value)
    const width = r.form === Form.Select ? r.vars.length : 3
    const ids = r.form === Form.Select ? r.rows : r.triples
    const rows: string[] = []
    for (let i = 0; i < ids.length; i += width) rows.push(Array.from(ids.subarray(i, i + width), (id) => termText(e, id)).join(' '))
    rows.sort()
    // CONSTRUCT results are a set; SELECT keeps duplicates (and their count).
    return r.form === Form.Select ? `${r.vars.join(',')}: ${rows.join('\n')}` : [...new Set(rows)].join('\n')
  } catch (err) {
    if (throwOnError) throw err
    if (err instanceof EngineError && err.interrupted) return undefined
    return 'error'
  }
}

interface Call {
  text: string
  variable?: string
  values: string[]
  graphs: string[]
}

describe.skipIf(!built)('Semblance queries on both builds', () => {
  // The shell's graph after a visit to every page, on WAT, and every query it ran (with its foci).
  const calls: Call[] = []
  let recording: EngineStore | undefined
  engineStoreHooks.created = (store) => {
    recording = store
    const text = (ts: unknown[]) => (ts as Parameters<EngineStore['idOf']>[0][]).map((t) => store.idOf(t)).filter((x) => x).map((id) => termText(store.engine, id))
    const { construct, constructFor, select } = store
    store.construct = (q, graphs) => (calls.push({ text: q, values: [], graphs: text(graphs) }), construct(q, graphs))
    store.select = (q, graphs) => (calls.push({ text: q, values: [], graphs: text(graphs) }), select(q, graphs))
    store.constructFor = (q, variable, values, graphs) => (calls.push({ text: q, variable, values: text(values), graphs: text(graphs) }), constructFor!(q, variable, values, graphs))
  }
  const shell = mountShell(5, 'wat', 'sparql')
  for (const page of ['Home', 'Docs', 'Components', 'Examples', 'Playground'] as const) shell.showPage(page)
  // The Data group too: its hex view and JSON tree feed magic relations from BIND (#281).
  {
    const f = shell.store.factory
    const [app, group] = [f.namedNode('https://semblance.dev/demo#app'), f.namedNode('https://semblance.dev/demo#galleryGroup')]
    shell.showPage('Components')
    shell.runtime.apply({ remove: shell.store.match(app, group, null), add: [f.quad(app, group, f.namedNode('https://semblance.dev/demo#GroupData'))] })
    shell.shell.flush()
  }
  engineStoreHooks.created = undefined
  const source = recording!.engine

  // The same graph in a fresh engine of each build.
  const engines = Object.fromEntries(
    KINDS.map((k) => {
      const e = new Engine(new WebAssembly.Module(readFileSync(wasm(k))))
      const memo = new Map<number, number>()
      const quads = source.match()
      for (let i = 0; i < quads.length; i += 4) e.add(...([0, 1, 2, 3].map((j) => transfer(source, e, quads[i + j]!, memo)) as [number, number, number, number]))
      return [k, { e, ids: new Map([...memo].map(([from, to]) => [termText(source, from), to])) }]
    }),
  ) as Record<(typeof KINDS)[number], { e: Engine; ids: Map<string, number> }>
  // A term by its text in an engine (those the calls name are in the graph or were interned while recording).
  const idOf = (k: (typeof KINDS)[number], text: string) => engines[k].ids.get(text) ?? 0

  const FUEL = 20_000_000

  it('hold the same graph', () => {
    expect(engines.wat.e.quadCount()).toBe(source.quadCount())
    expect(engines.rust.e.quadCount()).toBe(source.quadCount())
  })

  // match_batch (ABI 4, #248): each pattern's quads as match gives them alone, the same on both builds.
  it('answer a batch of patterns as each pattern alone', () => {
    const quads = source.match()
    let seed = 248
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32
    const patterns: string[][] = []
    for (let i = 0; i < 2000; i++) {
      const at = 4 * Math.floor(next() * (quads.length / 4))
      let m = Math.floor(next() * 16)
      if (!(m & 5)) m |= 1
      // A blank node's text is not its own (termText), so it stays unbound; a node stays bound.
      const p = [0, 1, 2, 3].map((j) => (m & (1 << j) && source.kind(quads[at + j]!) !== Kind.BlankNode ? termText(source, quads[at + j]!) : ''))
      if (p[0] || p[2]) patterns.push(p)
    }
    patterns.push(['<http://never.example/seen>', '', '', ''])
    const answers = KINDS.map((k) => {
      const { e } = engines[k]
      const ids = patterns.flatMap((p) => p.map((t) => (t ? idOf(k, t) || e.iri(t.slice(1, -1)) : 0)))
      const text = (r: Uint32Array) => {
        const out: string[] = []
        for (let i = 0; i < r.length; i += 4) out.push([0, 1, 2, 3].map((j) => termText(e, r[i + j]!)).join(' '))
        return out.sort().join('\n')
      }
      const batch = e.matchBatch(ids).map(text)
      const alone = patterns.map((_, i) => text(e.match(...(Array.from(ids.slice(i * 4, i * 4 + 4)) as [number, number, number, number]))))
      expect(batch, k).toEqual(alone)
      return batch
    })
    expect(answers[0]).toEqual(answers[1])
    expect(answers[0]!.filter(Boolean).length).toBeGreaterThan(500)
  })

  it('give the same results for every query the shell ran, interpreted and compiled', () => {
    const seen = new Set<string>()
    const mismatches: string[] = []
    let compared = 0
    for (const c of calls) {
      const key = JSON.stringify(c)
      if (seen.has(key)) continue
      seen.add(key)
      for (const compiled of [false, true]) {
        const out = KINDS.map((k) => {
          const { e } = engines[k]
          e.setFuel(FUEL)
          const q = e.prepare(c.text)
          try {
            if (c.variable) q.bindValues(c.variable, c.values.map((v) => idOf(k, v)).filter((x) => x))
            return results(e, q, c.graphs.map((g) => idOf(k, g)), compiled)
          } finally {
            q.release()
            e.setFuel()
          }
        })
        if (out.includes(undefined) || out.includes('declined')) continue
        compared++
        if (out[0] !== out[1]) mismatches.push(`${compiled ? 'compiled' : 'interpreted'}: ${c.text.split('\n').filter((l) => !/^PREFIX/i.test(l)).join(' ').slice(0, 300)}\n  rust ${out[0]!.slice(0, 300)}\n  wat  ${out[1]!.slice(0, 300)}`)
      }
    }
    expect(mismatches).toEqual([])
    expect(compared).toBeGreaterThan(500)
  }, 300_000)

  it('renders a populated Calendar through both genuine compiled paths', () => {
    const raw = semblanceQueries().find(q => q.includes('rdfhtml:class "sem-cal-grid"'))
    expect(raw).toBeDefined()
    const text = SPARQL_PREFIXES + '\n' + raw!
    const outputs: string[] = []
    for (const compiled of [false, true]) for (const kind of KINDS) {
      const { e } = engines[kind]
      const q = e.prepare(text)
      try {
        q.bind('this', e.iri('https://semblance.dev/demo#ex-calendar-week'))
        e.setFuel(FUEL)
        const before = { ...e.stats }
        let output: string | undefined
        try { output = results(e, q, [], compiled, true) }
        catch (cause) { throw new Error(`${kind} ${compiled ? 'compiled' : 'interpreted'} populated Calendar failed`, { cause }) }
        expect(output).toBeDefined()
        expect(output).not.toBe('')
        expect(output).not.toBe('error')
        expect(output).not.toBe('declined')
        if (compiled) {
          expect(q.isCompiled).toBe(true)
          expect(e.stats.compiledRuns - before.compiledRuns).toBe(1)
          expect(e.stats.fallbacks - before.fallbacks).toBe(0)
        }
        outputs.push(output!)
      } finally { q.release(); e.setFuel() }
    }
    for (const output of outputs) expect(output).toBe(outputs[0])
  }, 300_000)

  it('prepare the same corpus queries, and give the same results for them run on their own', () => {
    const prefixed = (q: string) => SPARQL_PREFIXES + '\nPREFIX ui: <https://semblance.dev/demo#>\nPREFIX ex: <https://example.org/todo#>\nPREFIX perf: <https://semblance.dev/ns/perf#>\n' + q
    const mismatches: string[] = []
    let compared = 0
    const corpus = semblanceQueries()
    for (const raw of corpus) {
      const text = prefixed(raw.replace(/\b(LIMIT|OFFSET)\s+\$\w+/g, '$1 1'))
      const params = [...new Set([...raw.matchAll(/\$(\w+)/g)].map((m) => m[1]!))]
      for (const compiled of [false, true]) {
        const out = KINDS.map((k) => {
          const { e } = engines[k]
          let q: Query
          try {
            q = e.prepare(text)
          } catch {
            return 'unprepared'
          }
          e.setFuel(FUEL)
          try {
            // Parameters bound to the app's node, the way a rule's $this is bound to a focus.
            for (const p of params) q.bind(p, e.iri('https://semblance.dev/demo#app'))
            return results(e, q, [], compiled)
          } finally {
            q.release()
            e.setFuel()
          }
        })
        if (out.includes(undefined) || out.includes('declined')) continue
        compared++
        if (out[0] !== out[1]) mismatches.push(`${compiled ? 'compiled' : 'interpreted'}: ${raw.split('\n').filter((l) => !/^PREFIX/i.test(l)).join(' ').slice(0, 300)}\n  rust ${out[0]!.slice(0, 300)}\n  wat  ${out[1]!.slice(0, 300)}`)
      }
    }
    expect(mismatches).toEqual([])
    expect(compared).toBeGreaterThan(corpus.length)
  }, 300_000)

  it('give the same results for the calendar rules on a calendar, within the budget (#190)', () => {
    // A UNION of branches joined with the calendar's row: one branch's subquery projects ?dayP,
    // which must not stop the others from being passed it (Rust ran them for every property's
    // range, out of its budget interpreted and out of memory compiled).
    const data = `@prefix c: <https://semblance.dev/ns/component#> . @prefix ex: <https://example.org/cal#> .
      @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix sem: <https://semblance.dev/ns/core#> . @prefix sh: <http://www.w3.org/ns/shacl#> .
      ex:cal a c:Calendar ; c:dayProperty ex:day ; c:startProperty ex:start ; c:durationProperty ex:dur ; c:labelProperty rdfs:label ;
        c:item ex:m1 , ex:m2 , ex:m3 ; c:label "Rooms" ; c:fromHour 9 .
      ex:day rdfs:range ex:Day . ex:mon a ex:Day ; sem:order 1 ; rdfs:label "Mon" . ex:tue a ex:Day ; sem:order 2 ; rdfs:label "Tue" .
      ex:m1 a ex:Meeting ; ex:day ex:mon ; ex:start 10 ; ex:dur 1.5 ; rdfs:label "Standup" ; ex:room ex:r1 .
      ex:m2 a ex:Meeting ; ex:day ex:mon ; ex:start 10.5 ; ex:room ex:r1 . ex:m3 a ex:Meeting ; ex:day ex:tue ; ex:start 14 ; ex:room ex:r2 .
      ex:shape c:exclusiveBy ex:room ; sh:targetClass ex:Meeting .`
    const rules = semblanceQueries().filter((q) => /CONSTRUCT[^]*\$this a\/rdfs:subClassOf\* c:Calendar/.test(q))
    expect(rules.length).toBeGreaterThan(1)
    for (const k of KINDS) engines[k].e.load(Format.Turtle, data)
    for (const raw of rules)
      for (const compiled of [false, true]) {
        const out = KINDS.map((k) => {
          const { e } = engines[k]
          const q = e.prepare(SPARQL_PREFIXES + '\n' + raw)
          e.setFuel(FUEL)
          try {
            q.bind('this', e.iri('https://example.org/cal#cal'))
            return results(e, q, [], compiled)
          } finally {
            q.release()
            e.setFuel()
          }
        })
        expect(out[0], `${compiled ? 'compiled' : 'interpreted'}: ${raw.slice(0, 120)}`).toBe(out[1])
        expect(out[0]?.split('\n').length).toBeGreaterThan(10)
      }
  }, 300_000)
})

describe.skipIf(!built)('SELECT * on both builds (#449)', () => {
  // SELECT * projects the in-scope variables (SPARQL 1.1, 18.2.1), in order of appearance: not a
  // FILTER's, an EXISTS's, a MINUS's, an ORDER BY's or a SERVICE endpoint's. Their columns are
  // always unbound, so comparing rows alone never sees an extra one.
  const cases: [string, string][] = [
    ['SELECT * { ?s ?p ?o FILTER(BOUND(?z)) }', 's p o'],
    ['SELECT * { SERVICE ?ep { ?s ?p ?o } }', 's p o'],
    ['SELECT * { SERVICE ?ep { ?s ?p ?o } ?ep :q ?w }', 's p o ep w'],
    ['SELECT * { SERVICE <http://x/> { FILTER(?b) ?a :p ?b FILTER(?k) } }', 'a b'],
    ['SELECT * { FILTER(?b) ?a ?b ?c }', 'a b c'],
    ['SELECT * { ?s ?p ?o BIND(?q AS ?y) ?q ?r ?t }', 's p o y q r t'],
    ['SELECT * { ?a :p ?x MINUS { ?b :q ?c } ?b :r ?d }', 'a x b d'],
    ['SELECT * { ?a :p ?x FILTER NOT EXISTS { ?e :q ?f } }', 'a x'],
    ['SELECT * { ?a :p ?x FILTER EXISTS { ?a :q ?f } }', 'a x'],
    ['SELECT * { ?a :p ?x OPTIONAL { ?x :q ?y FILTER(?w) } }', 'a x y'],
    ['SELECT * { ?a :p ?b } ORDER BY ?c', 'a b'],
    ['SELECT * { ?a :p ?b } VALUES ?v { 1 }', 'a b v'],
    ['SELECT * { ?s ?p ?o BIND(?q AS ?y) { ?q ?r ?t } UNION { ?u ?v ?w } GRAPH ?g { ?x :z ?y } }', 's p o y q r t u v w g x'],
    ['SELECT * { ?r :p <<( ?s ?q ?o )>> }', 'r s q o'],
    ['SELECT * { ?a :p ?b . [] :q ?a }', 'a b'],
    ['SELECT * { { SELECT * { ?a :p ?h FILTER(?zz) } } ?a :q ?b }', 'a h b'],
    ['SELECT * { { SELECT * { ?a :p ?b } VALUES ?v { 1 } } }', 'a b v'],
    ['SELECT * { { SELECT * { ?a :p ?b { SELECT * { ?c :q ?a FILTER(?nn) } } } } ?zz :r ?a }', 'a b c zz'],
    ['SELECT * { ?a :p ?b { SELECT * {} } }', 'a b'],
  ]
  const engines = KINDS.map((k) => [k, new Engine(new WebAssembly.Module(readFileSync(wasm(k))))] as const)

  it.each(cases)('%s projects %s', (text, vars) => {
    for (const [k, e] of engines) {
      const q = e.prepare(`PREFIX : <http://example.org/> ${text}`)
      try {
        expect(q.vars.join(' '), k).toBe(vars)
      } finally {
        q.release()
      }
    }
  })
})

describe.skipIf(!built)('Zero-length paths on both builds (#619)', () => {
  // A zero-length match (x*, x?) at a constant end is that constant, in the graph or not, whether the
  // other end is free or already bound to it (by VALUES, BIND or a join that binds it first). Only
  // when both ends are variables must the match be a node of the graph. The unordered rows, by local
  // name; '()' is a row of no columns.
  const cases: [string, string, string[]][] = [
    ['', ':a (:p1/:p2/:p3)* ?x', [':a']],
    ['', 'VALUES ?x { :a } :a (:p1/:p2/:p3)* ?x', [':a']],
    ['', ':a (:p1/:p2/:p3)* ?x VALUES ?x { :a }', [':a']],
    ['', ':a (:p1/:p2/:p3)* :a', ['()']],
    ['', 'VALUES ?t { :a :z } :a (:p/:p)? ?t', [':a']],
    ['', 'VALUES ?x { :a :z } :a :p* ?x', [':a']],
    ['', 'VALUES ?x { :a :z } :a :p? ?x', [':a']],
    ['', 'VALUES ?x { :a :z } :a :p+ ?x', []],
    ['', 'VALUES ?x { :a :z } ?x :p* :a', [':a']],
    ['', 'VALUES ?x { :a :z } ?x ^:p* :a', [':a']],
    ['', 'VALUES ?x { :a :z } ?x :p? :a', [':a']],
    ['', 'BIND(:a AS ?x) :a :p* ?x', [':a']],
    ['', 'VALUES ?x { :a } ?x :p* ?y', []],
    ['', 'VALUES (?x ?y) { (:a :a) } ?x :p* ?y', []],
    ['', 'VALUES ?y { :a } ?x :p? ?y', []],
    // :a only a predicate: not a node of the graph
    [':s :a :o .', ':s ?x :o . :a :p* ?x', [':a']],
    [':s :a :o .', ':a :p* ?x . :s ?x :o', [':a']],
    [':s :a :o .', ':s ?x :o . ?x :p* ?y', []],
    [':s :a :o .', ':s ?x :o . ?y :p? ?x', []],
    [':a :p :b .', 'VALUES ?x { :a :b :z } :a :p* ?x', [':a', ':b']],
    [':a :p :b .', 'VALUES (?x ?y) { (:a :a) (:b :b) (:z :z) } ?x :p* ?y', [':a :a', ':b :b']],
    [':a :p :b .', 'VALUES ?x { :a :b :z } ?x :p* :b', [':a', ':b']],
    [':a :p :b .', 'VALUES ?x { :a :b :z } ?x :p* :z', [':z']],
  ]
  const modules = KINDS.map((k) => [k, new WebAssembly.Module(readFileSync(wasm(k)))] as const)

  it.each(cases)('%s { %s }', (data, pattern, expected) => {
    for (const [k, m] of modules)
      for (const compiled of [false, true]) {
        const e = new Engine(m)
        if (data) e.load(Format.Turtle, `@prefix : <http://example.org/> . ${data}`)
        const q = e.prepare(`PREFIX : <http://example.org/> SELECT * { ${pattern} }`)
        try {
          if (compiled) expect(q.compile(), `${k} compiles`).toBeNull()
          const r = q.run([])
          if (r.form !== Form.Select) throw new Error('not a SELECT')
          const width = r.vars.length
          const rows: string[] = []
          if (!width) for (let i = 0; i < r.count; i++) rows.push('()')
          for (let i = 0; width && i < r.rows.length; i += width)
            rows.push(Array.from(r.rows.subarray(i, i + width), (id) => e.value(id).replace('http://example.org/', ':')).join(' '))
          expect(rows.sort(), `${k} ${compiled ? 'compiled' : 'interpreted'}`).toEqual(expected)
        } finally {
          q.release()
        }
      }
  })
})

describe.skipIf(!built)('Jelly on both builds (#433)', () => {
  // The same statements, in the same order, into each build: N3.js parses, each engine interns.
  const texts = ['ontology/core.ttl', 'ontology/layers/style.ttl', 'demo/app.ttl'].map((f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'))
  const quads = texts.flatMap((t) => new Parser().parse(t))
  const intern = (e: Engine, t: RdfTerm): number => {
    switch (t.termType) {
      case 'NamedNode':
        return e.iri(t.value)
      case 'BlankNode':
        return e.bnode(t.value)
      case 'Literal':
        return t.language ? e.langLiteral(t.value, t.language) : e.literal(t.value, e.iri(t.datatype.value))
      case 'Quad':
        return e.triple(intern(e, t.subject), intern(e, t.predicate), intern(e, t.object))
      default:
        return DEFAULT_GRAPH
    }
  }
  const builds = Object.fromEntries(
    KINDS.map((k) => {
      const e = new Engine(new WebAssembly.Module(readFileSync(wasm(k))))
      const ids = new Uint32Array(quads.length * 4)
      quads.forEach((q, i) => ids.set([intern(e, q.subject), intern(e, q.predicate), intern(e, q.object), intern(e, q.graph)], i * 4))
      return [k, { e, ids }]
    }),
  ) as Record<(typeof KINDS)[number], { e: Engine; ids: Uint32Array }>
  const OPTIONS = [{ physical: 2 as const }, { physical: 2 as const, frameRows: 50, maxNames: 128, maxPrefixes: 8, maxDatatypes: 4 }, { physical: 1 as const, maxPrefixes: 0, streamType: 1 as const }]
  const write = (k: (typeof KINDS)[number], o: (typeof OPTIONS)[number]) => {
    const w = builds[k].e.jellyWriter(o)
    const parts: Uint8Array[] = []
    for (let i = 0; i < quads.length; i += 100) {
      parts.push(w.write(builds[k].ids.subarray(i * 4, Math.min(quads.length, i + 100) * 4)))
      if (o.streamType) w.message()
    }
    parts.push(w.flush())
    w.release()
    return concat(parts)
  }
  const text = (e: Engine, ids: Uint32Array) => {
    const out: string[] = []
    for (let i = 0; i < ids.length; i += 4) out.push(Array.from(ids.subarray(i, i + 4), (x) => (e.kind(x) === Kind.BlankNode ? '_' : termText(e, x))).join(' '))
    return out
  }

  it('write the same bytes as each other and as the TypeScript codec', () => {
    for (const o of OPTIONS) {
      const [rust, wat] = [write('rust', o), write('wat', o)]
      expect(Buffer.from(wat).equals(Buffer.from(rust)), JSON.stringify(o)).toBe(true)
      const ts = new JellyWriter(o)
      const parts: Uint8Array[] = []
      for (let i = 0; i < quads.length; i++) {
        parts.push(...ts.add(quads[i]!).map(delimit))
        if (o.streamType && (i + 1) % 100 === 0) ts.endMessage()
      }
      if (o.streamType && quads.length % 100) ts.endMessage()
      parts.push(delimit(ts.flush()!))
      expect(Buffer.from(concat(parts)).equals(Buffer.from(wat)), 'ts ' + JSON.stringify(o)).toBe(true)
    }
  })

  it('read every stream back, frame by frame, to the same statements and message ends', () => {
    const expected = text(builds.wat.e, builds.wat.ids)
    for (const o of OPTIONS) {
      const bytes = write('wat', o)
      const seen: number[][] = []
      for (const k of KINDS) {
        const e = new Engine(new WebAssembly.Module(readFileSync(wasm(k))))
        const r = e.jellyReader()
        const got: string[] = []
        const ends: number[] = []
        for (const f of frames(bytes)) {
          const at = got.length
          got.push(...text(e, r.read(f, true)))
          for (const end of r.ends()) ends.push(at + end)
        }
        if (r.finish()) ends.push(got.length)
        // A stream of triples puts its statements in the default graph.
        expect(got).toEqual(o.physical === 1 ? expected.map((s) => s.replace(/ \S+$/, ' DEFAULT')) : expected)
        seen.push(ends)
      }
      expect(seen[0]).toEqual(seen[1])
      if (o.streamType) expect(seen[0]!.length).toBe(Math.ceil(quads.length / 100))
    }
  })

  it('refuse the same malformed frames', () => {
    const good = write('wat', OPTIONS[0]!)
    const frame = [...frames(good)][0]!
    for (let cut = 1; cut < Math.min(frame.length, 400); cut += 7) {
      const outcome = KINDS.map((k) => {
        const e = new Engine(new WebAssembly.Module(readFileSync(wasm(k))))
        try {
          return String(e.jellyReader().read(frame.subarray(0, cut)).length)
        } catch {
          return 'error'
        }
      })
      expect(outcome[0], `cut at ${cut}`).toBe(outcome[1])
    }
  })
})

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) out.set(p, (at += p.length) - p.length)
  return out
}
