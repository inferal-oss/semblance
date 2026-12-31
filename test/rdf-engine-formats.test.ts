import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { entails } from '../rdf-engine/host/entail.ts'
import { Engine, Form, Format } from '../rdf-engine/host/engine.ts'
import { loadRdfXml, rdfXmlToNTriples } from '../rdf-engine/host/rdfxml.ts'
import { toCsv, toNQuads, toTsv } from '../rdf-engine/host/serialize.ts'

// What the engines' host reads and writes beyond the ABI's formats (rdf-engine/host/), and the
// graphs an update leaves, alike on both builds. The W3C suites (rdf-engine/conformance/) cover the
// formats themselves; these are the cases they leave out: limits, errors, exact bytes, undoing.

const BUILDS = ['wat', 'rust'] as const
const modules = Object.fromEntries(BUILDS.map((b) => [b, new WebAssembly.Module(readFileSync(new URL(`../rdf-engine/build/${b}.wasm`, import.meta.url)))]))

const doc = (body: string, attrs = '') => `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:x="http://x/" ${attrs}>${body}</r:RDF>`

describe('RDF/XML', () => {
  it('expands the entities a document declares, in names of things and in content', () => {
    const text = `<!DOCTYPE r:RDF [<!ENTITY x "http://x/"> <!ENTITY y "&x;y"> <!ENTITY el "<x:q>&#65;</x:q>"> <!ELEMENT a (b)>]>
${doc('<r:Description r:about="&y;">&el;<x:p>1 &lt; 2 <![CDATA[& 3]]></x:p></r:Description>')}`
    expect(rdfXmlToNTriples(text)).toBe('<http://x/y> <http://x/q> "A" .\n<http://x/y> <http://x/p> "1 < 2 & 3" .\n')
  })

  it.each([
    ['an entity from outside', '<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]>\n' + doc('<r:Description><x:p>&e;</x:p></r:Description>'), /line 2: entity e is not declared/],
    ['an entity that contains itself', '<!DOCTYPE a [<!ENTITY a "&b;"><!ENTITY b "&a;">]>' + doc('<r:Description x:p="&a;"/>'), /contains itself/],
    ['entities that multiply', `<!DOCTYPE a [<!ENTITY e0 "0123456789">${Array.from({ length: 9 }, (_, i) => `<!ENTITY e${i + 1} "${`&e${i};`.repeat(10)}">`).join('')}]>` + doc('<r:Description x:p="&e9;"/>'), /expand to too much/],
    ['elements nested too deep', doc('<r:Description><x:p>'.repeat(5000)), /nested deeper than 1000/],
    ['an element closed by another', doc('\n<r:Description>\n</x:p>'), /line 3: element r:Description is closed by x:p/],
    ['a prefix nobody declared', doc('<y:T/>'), /prefix y is not declared/],
    ['an attribute given twice by namespace', doc('<r:Description xmlns:z="http://x/" x:p="1" z:p="2"/>'), /given twice/],
    ['text between nodes', doc('stray'), /text in r:RDF/],
    ['a relative IRI with no base', doc('<r:Description r:about="a" x:p="1"/>'), /relative, and there is no base/],
    ['a document cut short', '<r:RDF', /line 1/],
  ])('refuses %s', (_, text, why) => {
    expect(() => rdfXmlToNTriples(text)).toThrow(why)
  })

  it('reads a large document in time that grows with its size', () => {
    const n = 20_000
    const text = doc(Array.from({ length: n }, (_, i) => `<r:Description r:about="http://x/${i}"><x:p>${i}</x:p></r:Description>\n`).join(''))
    const t = performance.now()
    expect(rdfXmlToNTriples(text).split('\n').length).toBe(n + 1)
    expect(performance.now() - t).toBeLessThan(5000)
  })

  it.each(BUILDS)('%s: a document the engine refuses adds nothing, and blank nodes are its own', (b) => {
    const e = new Engine(modules[b]!)
    expect(() => loadRdfXml(e, doc('<r:Description r:about="http://x/a" x:p="1"/><r:Description r:about="http://x/a b" x:p="1"/>'))).toThrow()
    expect(e.quadCount()).toBe(0)
    const one = doc('<r:Description r:nodeID="n" x:p="1"/>')
    loadRdfXml(e, one)
    loadRdfXml(e, one)
    expect(e.quadCount()).toBe(2)
  })
})

describe.each(BUILDS)('%s: writing', (b) => {
  const load = (text: string) => {
    const e = new Engine(modules[b]!)
    e.load(Format.TriG, text)
    return e
  }

  it('canonical N-Quads: a line a quad, in code point order, reading back to the same', () => {
    const e = load('<g:g> { <s:\u{1F600}> <p:p> "x\\u007Fy\\n" . <s:\uFFEE> <p:p> "l"@EN--ltr } <s:a> <p:p> <<( <s:b> <p:q> 1 )>> .')
    const text = toNQuads(e)
    expect(text).toBe(
      '<s:a> <p:p> <<( <s:b> <p:q> "1"^^<http://www.w3.org/2001/XMLSchema#integer> )>> .\n' +
        '<s:\uFFEE> <p:p> "l"@en--ltr <g:g> .\n' +
        '<s:\u{1F600}> <p:p> "x\\u007Fy\\n" <g:g> .\n',
    )
    const again = new Engine(modules[b]!)
    again.load(Format.NQuads, text)
    expect(toNQuads(again)).toBe(text)
  })

  it('CSV and TSV, to the byte', () => {
    const e = load('')
    const r = e.prepare('SELECT ?a ?b ?c { VALUES (?a ?b ?c) { (<x:a> "say \\"a,b\\"\\n" UNDEF) (1 1.5 1e0) ("01"^^<http://www.w3.org/2001/XMLSchema#integer> "t\\tab"@en true) } }').run()
    expect(toCsv(e, r)).toBe('a,b,c\r\nx:a,"say ""a,b""\n",\r\n1,1.5,1e0\r\n01,t\tab,true\r\n')
    expect(toTsv(e, r)).toBe('?a\t?b\t?c\n<x:a>\t"say \\"a,b\\"\\n"\t\n1\t1.5\t1e0\n01\t"t\\tab"@en\t"true"^^<http://www.w3.org/2001/XMLSchema#boolean>\n')
    expect(() => toCsv(e, e.prepare('ASK {}').run())).toThrow(/SELECT/)
  })
})

describe.each(BUILDS)('%s: entailment', (b) => {
  const graph = (text: string) => {
    const e = new Engine(modules[b]!)
    e.load(Format.Turtle, 'PREFIX : <http://x/> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>\n' + text)
    return e
  }
  const XSD = 'http://www.w3.org/2001/XMLSchema#'

  it('follows subclasses under RDFS only, and changes neither graph', () => {
    const premise = graph(':a a :C . :C rdfs:subClassOf :D . :D rdfs:subClassOf :E .')
    const conclusion = graph('[] a :E .')
    expect(entails(modules[b]!, premise, conclusion, { regime: 'RDFS' })).toBe(true)
    expect(entails(modules[b]!, premise, conclusion, { regime: 'RDF' })).toBe(false)
    expect([premise.quadCount(), conclusion.quadCount()]).toEqual([3, 1])
  })

  it('compares values of recognized datatypes, and finds clashes', () => {
    const recognized = [XSD + 'integer', XSD + 'decimal']
    expect(entails(modules[b]!, graph(':a :p 1.0 .'), graph(':a :p 01 .'), { recognized })).toBe(true)
    expect(entails(modules[b]!, graph(':a :p 1.0 .'), graph(':a :p 01 .'))).toBe(false)
    expect(entails(modules[b]!, graph(':a :p "x"^^xsd:integer .'), undefined, { recognized })).toBe(true)
    expect(entails(modules[b]!, graph(':p rdfs:range xsd:integer . :a :p 1.5 .'), undefined, { regime: 'RDFS', recognized })).toBe(true)
    expect(entails(modules[b]!, graph(':p rdfs:range xsd:integer . :a :p 1 .'), undefined, { regime: 'RDFS', recognized })).toBe(false)
    expect(() => entails(modules[b]!, graph(''), graph(''), { recognized: [XSD + 'date'] })).toThrow(/cannot be recognized/)
  })
})

describe.each(BUILDS)('%s: the graphs an update leaves', (b) => {
  const graphs = (e: Engine) => {
    const r = e.prepare('SELECT ?g { GRAPH ?g {} }').run()
    return r.form === Form.Select ? Array.from(r.rows, (g) => e.value(g)).sort().join(' ') : ''
  }

  it('CREATE and CLEAR leave a graph that exists empty, DROP and MOVE none', () => {
    const e = new Engine(modules[b]!)
    const steps: [string, string][] = [
      ['CREATE GRAPH <g:a>', 'g:a'],
      ['INSERT DATA { GRAPH <g:b> { <s:s> <p:p> 1 } }', 'g:a g:b'],
      ['CLEAR GRAPH <g:b>', 'g:a g:b'],
      ['COPY <g:b> TO <g:c>', 'g:a g:b g:c'],
      ['MOVE <g:a> TO <g:d>', 'g:b g:c g:d'],
      ['ADD <g:d> TO <g:e>', 'g:b g:c g:d g:e'],
      ['DROP GRAPH <g:b>', 'g:c g:d g:e'],
      ['CLEAR ALL', 'g:c g:d g:e'],
      ['DROP NAMED', ''],
      // One nobody made goes with its last quad.
      ['INSERT DATA { GRAPH <g:f> { <s:s> <p:p> 1 } } ; DELETE WHERE { GRAPH <g:f> { ?s ?p ?o } }', ''],
    ]
    for (const [update, after] of steps) {
      e.update(update)
      // Their names are kept when unused terms are not.
      e.collect()
      expect(graphs(e), update).toBe(after)
    }
  })

  it('refuses what names a graph that is not there, or makes one that is, unless SILENT', () => {
    const e = new Engine(modules[b]!)
    e.update('CREATE GRAPH <g:a>')
    expect(() => e.update('CREATE GRAPH <g:a>')).toThrow(/already exists/)
    for (const op of ['CLEAR GRAPH <g:x>', 'DROP GRAPH <g:x>', 'COPY <g:x> TO <g:a>', 'MOVE <g:x> TO <g:a>', 'ADD <g:x> TO <g:a>']) {
      expect(() => e.update(op), op).toThrow(/no such graph/)
      e.update(op.replace(/^\w+/, '$& SILENT'))
    }
    expect(graphs(e)).toBe('g:a')
  })

  it('undoes them with the update that fails', () => {
    const e = new Engine(modules[b]!)
    e.update('CREATE GRAPH <g:a> ; INSERT DATA { GRAPH <g:b> { <s:s> <p:p> 1 } }')
    expect(() => e.update('DROP GRAPH <g:a> ; CREATE GRAPH <g:c> ; CLEAR NAMED ; DROP GRAPH <g:none>')).toThrow(/no such graph/)
    expect(graphs(e)).toBe('g:a g:b')
    // g:b was not made by the CLEAR undone: it goes with its quad.
    e.update('DELETE WHERE { GRAPH <g:b> { ?s ?p ?o } }')
    expect(graphs(e)).toBe('g:a')
  })
})

it('an absolute IRI is kept as written, dot segments included, whatever the base', () => {
  for (const b of BUILDS)
    for (const base of ['', 'http://z/y/']) {
      const e = new Engine(modules[b]!)
      e.load(Format.Turtle, '<http://a/b/../c> <p:p> <../d> .', 'http://z/y/')
      const r = e.prepare('SELECT ?o (IRI("http://a/./b") AS ?i) { <http://a/b/../c> <p:p> ?o }', base).run()
      expect(r.form === Form.Select && Array.from(r.rows, (x) => e.value(x)), b).toEqual(['http://z/d', 'http://a/./b'])
    }
})
