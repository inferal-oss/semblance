// The panel's host: it asks the page (connection.ts) and writes what it hears as records into the
// panel's own graph (panel.ttl), which renders them.
import type { NamedNode, Quad } from '@rdfjs/types'
import type { MountedApp } from '../../../src/web/mount.ts'
import type { ComponentNode, Statement, TurnRecord } from './agent.ts'
import type { Connection } from './connection.ts'

const DT = 'https://semblance.dev/ns/devtools#'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDF_TYPE = RDF + 'type'
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label'
const XSD = 'http://www.w3.org/2001/XMLSchema#'
/** Interactions listed; older ones go. */
const TURNS = 200

/** An IRI by its last part, as a person would say it. */
export const short = (iri: string): string => decodeURIComponent(iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1)) || iri

export function outcome(t: TurnRecord): string {
  if (t.added || t.removed) return `+${t.added} −${t.removed}${t.recorded ? '' : ' (not recorded)'}`
  if (!t.tried.length) return 'no reaction applies'
  return 'no change: every reaction tried asked for nothing'
}

export class Panel {
  private session?: string
  private after = 0
  private shown?: { app: number; revision: number }
  private nodes = new Map<string, { app: number; iri: string }>()
  private selection?: string
  private turns: { app: number; quads: Quad[] }[] = []
  private readonly written = new Map<string, Quad[]>()

  constructor(
    private readonly app: MountedApp,
    private readonly connection: Connection,
    /** Look for apps that are not in the page's registry (find.ts), and put them there: how many. */
    private readonly find: () => Promise<number> = async () => 0,
  ) {}

  private get f() {
    return this.app.store.factory
  }
  private nn = (iri: string): NamedNode => this.f.namedNode(iri)
  private say = (s: string, p: string, o: string | number, type?: string): Quad => this.f.quad(this.nn(s), this.nn(p), this.f.literal(String(o), type ? this.nn(XSD + type) : undefined))
  private is = (s: string, p: string, o: string): Quad => this.f.quad(this.nn(s), this.nn(p), this.nn(o))

  /** Replace what was written under a name: only what differs reaches the graph. */
  private write(name: string, quads: Quad[]): void {
    const key = (q: Quad) => JSON.stringify([q.subject.value, q.predicate.value, q.object.termType, q.object.value])
    const before = new Map((this.written.get(name) ?? []).map((q) => [key(q), q]))
    const now = new Map(quads.map((q) => [key(q), q]))
    this.written.set(name, [...now.values()])
    const add = [...now].filter(([k]) => !before.has(k)).map(([, q]) => q)
    const remove = [...before].filter(([k]) => !now.has(k)).map(([, q]) => q)
    if (add.length || remove.length) this.app.runtime.apply({ add, remove })
  }

  /** Ask once what happened, and show it. */
  async step(): Promise<void> {
    const p = await this.connection.ask('poll', this.after)
    if (p && p.session !== this.session) {
      // Another page load: nothing of the last one holds.
      this.session = p.session
      this.shown = undefined
      this.turns = []
    }
    const node = (id: number) => `${DT}app/${this.session}/${id}`
    const picked = this.app.store.match(this.nn(DT + 'session'), this.nn(DT + 'app'), null)[0]?.object.value
    const app = p?.apps.find((a) => node(a.id) === picked) ?? p?.apps[0]
const ids = (p?.apps ?? []).map((a) => a.id)
    // Each set of apps is a list of its own: a choice hears of its own statements changing, not of its list growing (#725).
    const cell = (i: number) => (i < ids.length ? `${DT}apps/${ids.join('-')}/${i}` : RDF + 'nil')
    this.write('apps', [
      this.is(DT + 'apps', 'https://semblance.dev/ns/component#options', cell(0)),
      ...(p?.apps ?? []).flatMap((a, i) => [
        this.is(cell(i), RDF + 'first', node(a.id)),
        this.is(cell(i), RDF + 'rest', cell(i + 1)),
        this.is(node(a.id), RDF_TYPE, DT + 'App'),
        this.say(node(a.id), LABEL, `${short(a.root)} (${a.id})`),
      ]),
    ])
    this.state('app', app && this.nn(node(app.id)))
    this.state('status', this.f.literal(app ? short(app.root) + (app.interactions ? '' : ' (its version of Semblance does not report interactions)') : 'no app found'))
    this.state('page', this.nn(DT + (app ? 'Found' : 'NotFound')))
    if (app) this.state('search')
    if (!app) {
      this.after = 0
      this.shown = undefined
      this.turns = []
      this.showTree(0, [])
      this.write('turns', [])
    } else {
      if (this.shown?.app !== app.id || this.shown.revision !== app.revision) {
        this.showTree(app.id, (await this.connection.ask('tree', app.id)) ?? [])
        this.shown = { app: app.id, revision: app.revision }
      }
      if (p!.turns.length) {
        this.after = p!.turns.at(-1)!.sequence
        this.turns = [...this.turns, ...p!.turns.map((t) => ({ app: t.app, quads: this.turn(t) }))].slice(-TURNS)
      }
      this.write('turns', this.turns.filter((t) => t.app === app.id).flatMap((t) => t.quads))
    }
    await this.follow()
    this.app.flush()
  }

  /** Search with the debugger, when the panel was asked to (dt:search). */
  async search(): Promise<void> {
    if (!this.app.store.match(this.nn(DT + 'session'), this.nn(DT + 'search'), this.nn(DT + 'Requested')).length) return
    this.state('search', this.nn(DT + 'Searching'))
    this.app.flush()
    let found = 0
    let failure: unknown
    try {
      found = await this.find()
    } catch (e) {
      failure = e
    }
    this.state('search', found ? undefined : this.nn(DT + (failure ? 'Failed' : 'Nothing')))
    this.state('failure', failure ? this.f.literal(failure instanceof Error ? failure.message : String(failure)) : undefined)
    await this.step()
  }

  /** Show the component selected in the tree (dt:selected), and outline it on the page. */
  async follow(): Promise<void> {
    const picked = this.app.store.match(this.nn(DT + 'session'), this.nn(DT + 'selected'), null)[0]?.object.value
    const at = picked === undefined ? undefined : this.nodes.get(picked)
    if (picked !== this.selection) {
      this.selection = picked
      await this.connection.ask('highlight', at?.app ?? 0, at?.iri)
    }
    this.write('statements', at ? ((await this.connection.ask('describe', at.app, at.iri)) ?? []).flatMap((s, i) => this.statement(s, i)) : [])
  }

  /** Select the component of the element selected in the Elements panel. */
  async fromElements(): Promise<void> {
    const at = await this.connection.selected()
    if (at && at.app !== this.shown?.app) {
      // It is in another of the page's apps: that one is shown.
      this.state('app', this.nn(`${DT}app/${this.session}/${at.app}`))
      await this.step()
    }
    const node = at && [...this.nodes].find(([, n]) => n.app === at.app && n.iri === at.iri)?.[0]
    if (!node) return
    const f = this.f
    const session = this.nn(DT + 'session')
    const parents = (n: string): string[] => this.app.store.match(this.nn(n), this.nn(DT + 'parent'), null).flatMap((q) => [q.object.value, ...parents(q.object.value)])
    this.app.runtime.apply({
      remove: this.app.store.match(session, this.nn(DT + 'selected'), null),
      add: [f.quad(session, this.nn(DT + 'selected'), this.nn(node)), ...parents(node).map((p) => this.is(DT + 'tree', 'https://semblance.dev/ns/component#expandedNode', p))],
    })
    await this.follow()
    this.app.flush()
  }

  /** Say one thing about the session, in place of what was said; nothing takes it back. */
  private state(property: string, value?: Quad['object']) {
    const old = this.app.store.match(this.nn(DT + 'session'), this.nn(DT + property), null)
    if (value ? old.length === 1 && old[0]!.object.equals(value) : !old.length) return
    this.app.runtime.apply({ remove: old, add: value ? [this.f.quad(this.nn(DT + 'session'), this.nn(DT + property), value)] : [] })
  }

  private showTree(app: number, tree: ComponentNode[]) {
    const names = tree.map((n) => `${DT}node/${app}/${encodeURIComponent(n.iri)}`)
    this.nodes = new Map(names.map((name, i) => [name, { app, iri: tree[i]!.iri }]))
    this.write(
      'tree',
      tree.flatMap((n, i) => [
        this.is(names[i]!, RDF_TYPE, DT + 'Node'),
        this.is(names[i]!, DT + 'parent', n.parent === undefined ? DT + 'root' : names[n.parent]!),
        this.say(names[i]!, LABEL, n.label || short(n.iri)),
        this.say(names[i]!, DT + 'iri', n.iri),
        ...(n.type ? [this.say(names[i]!, DT + 'kind', short(n.type))] : []),
      ]),
    )
  }

  private statement(s: Statement, i: number): Quad[] {
    const at = `${DT}statement/${i}`
    const value = s.kind === 'iri' ? short(s.value) : s.kind === 'blank' ? '[ … ]' : `"${s.value}"${s.language ? '@' + s.language : ''}`
    return [this.is(at, RDF_TYPE, DT + 'Statement'), this.say(at, DT + 'predicate', short(s.predicate)), this.say(at, DT + 'object', value)]
  }

  private turn(t: TurnRecord): Quad[] {
    const at = `${DT}turn/${this.session}/${t.sequence}`
    const tried = t.tried.map((r) => `${short(r.reaction)} (${r.added || r.removed ? `+${r.added} −${r.removed}` : 'nothing'})`).join(', ')
    return [
      this.is(at, RDF_TYPE, DT + 'Turn'),
      this.say(at, DT + 'sequence', t.sequence, 'integer'),
      this.say(at, DT + 'event', short(t.type)),
      this.say(at, DT + 'target', short(t.target)),
      this.say(at, DT + 'outcome', outcome(t)),
      this.say(at, DT + 'reactions', tried || '—'),
      this.say(at, DT + 'runs', t.runs, 'integer'),
      this.say(at, DT + 'ms', t.ms.toFixed(1), 'decimal'),
    ]
  }
}
