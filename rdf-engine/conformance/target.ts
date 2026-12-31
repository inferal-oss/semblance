import type { JellyTarget } from './jelly.ts'
import type { Row, T } from './terms.ts'

export type RdfFormat = 'turtle' | 'ntriples' | 'nquads' | 'trig' | 'rdfxml'

export interface RdfFile {
  text: string
  format: RdfFormat
  /** The file's IRI, which is also its base IRI. */
  base: string
}

/** The dataset a test runs against: files for the default graph and named graphs. */
export interface Dataset {
  default: RdfFile[]
  named: { name: string; file: RdfFile }[]
  /** SERVICE endpoints the test provides (`qt:serviceData`): what each holds. */
  services?: { endpoint: string; data: RdfFile[] }[]
}

export type QueryResult =
  | { kind: 'boolean'; value: boolean }
  | { kind: 'bindings'; vars: string[]; rows: Map<string, T>[] }
  | { kind: 'graph'; quads: Row[] }

/** A dataset after an update: every quad, and the IRIs of the named graphs that exist, empty ones too. */
export interface Updated {
  quads: Row[]
  graphs: string[]
}

export interface Entailment {
  premise: RdfFile
  /** The graph that should follow; undefined: a contradiction (the premise is inconsistent). */
  conclusion?: RdfFile
  regime: string
  recognized: string[]
}

/**
 * What the conformance runner drives. A target is an engine plus a thin
 * adapter; every method throws on a syntax or evaluation error.
 */
export interface Target {
  readonly name: string
  /** Parse RDF and return its quads as rows (s, p, o, g). */
  parse(file: RdfFile): Row[]
  /** Parse a query without evaluating it. */
  parseQuery(text: string, base: string): void
  /** Parse an update without applying it. */
  parseUpdate(text: string, base: string): void
  query(dataset: Dataset, text: string, base: string): QueryResult
  /** Apply an update to the dataset. */
  update(dataset: Dataset, text: string, base: string): Updated
  /** Optional: a SELECT's results as a CSV or TSV document. */
  table?(dataset: Dataset, text: string, base: string, format: 'csv' | 'tsv'): string
  /** Optional: a document as canonical N-Triples or N-Quads. */
  canonical?(file: RdfFile): string
  /** Optional: whether a graph entails another (RDF Semantics). */
  entails?(e: Entailment): boolean
  /** Jelly (the `jelly` suite), when the target reads and writes it. */
  jelly?: JellyTarget
  /**
   * Optional: `query` and `update` with SERVICE and LOAD, the dataset's services answering
   * (and nothing else: any other endpoint or document is unreachable).
   */
  queryFetching?(dataset: Dataset, text: string, base: string): Promise<QueryResult>
  updateFetching?(dataset: Dataset, text: string, base: string): Promise<Updated>
}
