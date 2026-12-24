// The panel's host: it asks the page (connection.ts) and writes what it hears as records into the
// panel's own graph (panel.ttl), which renders them.
import type { NamedNode, Quad } from '@rdfjs/types'
import type { MountedApp } from '../../../src/web/mount.ts'
import { NS } from '../../../src/ns.ts'
import { compactIri, declaredPrefixes } from '../../../src/prefixes.ts'
import { toTurtle } from '../../../src/turtle.ts'
import { CATEGORY_IRI } from '../../../src/web/unmanaged.ts'
import type { AppInfo, ComponentNode, Poll, Statement, TermRecord, TurnRecord } from './agent.ts'
import type { Connection } from './connection.ts'
import { quad, Workbench } from './workbench.ts'

const DT = 'https://semblance.dev/ns/devtools#'
const SESSION = DT + 'session'
const C = 'https://semblance.dev/ns/component#'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDF_TYPE = RDF + 'type'
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label'
const XSD = 'http://www.w3.org/2001/XMLSchema#'
/** Interactions listed; older ones go. */
const TURNS = 200
/** How deep the tree is open at first. */
const OPENED = 3
/** How often the figures are read while they are shown. */
const FIGURES_MS = 1000
const TERM_TYPES = [NS.owl + 'Class', NS.owl + 'ObjectProperty', NS.owl + 'DatatypeProperty', RDF + 'Property']

/** An IRI by its last part, as a person would say it. */
export const short = (iri: string): string => decodeURIComponent(iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1)) || iri

const change = (added: number, removed: number): string => (added || removed ? `+${added} −${removed}` : '—')

/** What the host asks for the panel, one part at a time: only the area shown asks the page. */
type Area = 'componentsTab' | 'timelineTab' | 'queryTab' | 'unmanagedTab' | 'performanceTab'

export class Panel {
  private session?: string
  private after = 0
  private shown?: { app: number; revision: number; filter: string }
  private tree: ComponentNode[] = []
  private nodes = new Map<string, { app: number; iri: string }>()
  private outlined?: string
  private rendered?: string
  private turns: { record: TurnRecord; quads: Quad[] }[] = []
  private turnShown?: string
  private picking = false
  private picks = 0
  private surveyed?: number
  private figured = 0
  private vocabularyOf?: string
  private readonly known: ReadonlySet<string>
  private readonly workbench: Workbench
  private readonly written = new Map<string, Quad[]>()

  constructor(
    private readonly app: MountedApp,
    private readonly connection: Connection,
    /** Look for apps that are not in the page's registry (find.ts), and put them there: how many. */
    private readonly find: () => Promise<number> = async () => 0,
  ) {
    this.workbench = new Workbench(app)
    this.known = new Set(TERM_TYPES.flatMap((t) => app.store.match(null, this.nn(RDF_TYPE), this.nn(t)).map((q) => q.subject.value)))
  }

  private get f() {
    return this.app.store.factory
  }
  private nn = (iri: string): NamedNode => this.f.namedNode(iri)
  private say = (s: string, p: string, o: string | number, type?: string): Quad => this.f.quad(this.nn(s), this.nn(p), this.f.literal(String(o), type ? this.nn(XSD + type) : undefined))
  private is = (s: string, p: string, o: string): Quad => this.f.quad(this.nn(s), this.nn(p), this.nn(o))
  private one = (s: string, p: string) => this.app.store.match(this.nn(s), this.nn(p), null)[0]?.object.value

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

  /** A list as triples, its cells named by its members: a choice hears of another list, not of its list growing (#725). */
  private list(subject: string, property: string, members: string[]): Quad[] {
    const cell = (i: number) => (i < members.length ? `${subject}/list/${encodeURIComponent(members.join(' '))}/${i}` : RDF + 'nil')
    return [this.is(subject, property, cell(0)), ...members.flatMap((m, i) => [this.is(cell(i), RDF + 'first', m), this.is(cell(i), RDF + 'rest', cell(i + 1))])]
  }

  /** Ask once what happened, and show it. */
  async step(): Promise<void> {
    const p = await this.connection.ask('poll', this.after)
    if (p && p.session !== this.session) {
      // Another page load: nothing of the last one holds.
      this.session = p.session
      this.shown = this.outlined = this.rendered = this.surveyed = undefined
      this.turns = []
      this.picks = p.picked?.n ?? 0
      this.picking = p.picking
    }
    const apps = p?.apps ?? []
    const picked = this.one(SESSION, DT + 'app')
    const app = apps.find((a) => this.node(a.id) === picked) ?? apps[0]
    this.write('apps', [
      ...this.list(DT + 'apps', C + 'options', apps.map((a) => this.node(a.id))),
      ...apps.flatMap((a) => [this.is(this.node(a.id), RDF_TYPE, DT + 'App'), this.say(this.node(a.id), LABEL, `${short(a.root)} (${a.id})`)]),
      this.say(DT + 'noted', C + 'label', app && !app.interactions ? 'This app has an older version of Semblance, which does not report interactions.' : ''),
    ])
    this.state('app', app && this.nn(this.node(app.id)))
    this.state('page', this.nn(DT + (app ? 'Found' : 'NotFound')))
    if (app) this.state('search')
    if (!app) {
      this.after = 0
      this.shown = this.outlined = this.rendered = undefined
      this.turns = []
      this.state('selected')
      this.showTree(0, [], '')
      this.write('turns', [])
    } else {
      const filter = this.one(SESSION, DT + 'filter')?.trim().toLowerCase() ?? ''
      if (this.shown?.app !== app.id || this.shown.revision !== app.revision) this.tree = (await this.connection.ask('tree', app.id)) ?? []
      if (this.shown?.app !== app.id || this.shown.revision !== app.revision || this.shown.filter !== filter) {
        const anew = this.shown?.app !== app.id
        this.showTree(app.id, this.tree, filter)
        if (anew) this.open(this.tree.flatMap((n, i) => (this.depth(i) < OPENED ? [this.nodeName(app.id, n.iri)] : [])))
        this.shown = { app: app.id, revision: app.revision, filter }
      }
      if (p!.turns.length) {
        this.after = p!.turns.at(-1)!.sequence
        this.turns = [...this.turns, ...p!.turns.map((record) => ({ record, quads: this.turn(record) }))].slice(-TURNS)
      }
      this.write('turns', this.turns.filter((t) => t.record.app === app.id).flatMap((t) => t.quads))
      await this.pick(p!)
    }
    await this.follow()
    if (app) await this.area(app)
    this.app.flush()
  }

  /** What only the area shown needs. */
  private async area(app: AppInfo): Promise<void> {
    const at = short(this.one(DT + 'views', C + 'selected') ?? '') as Area
    if (at === 'timelineTab') this.showTurn(this.one(DT + 'turn-grid', C + 'selectedRow'))
    if (at === 'queryTab') {
      await this.vocabulary(app.id)
      const following = this.one(SESSION, DT + 'followUpdates') === 'true'
      await this.workbench.step(`${this.node(app.id)} ${following ? `${app.revision} ${this.after}` : ''}`, (text, construct) => this.connection.ask('query', app.id, text, construct))
    }
    if (at === 'unmanagedTab') await this.survey(app.id, this.surveyed !== app.id)
    if (at === 'performanceTab') await this.figures(app.id)
  }

  /** What the panel's buttons asked for (dt:ask), and the layers turned on or off. */
  async act(): Promise<void> {
    const ask = short(this.one(SESSION, DT + 'ask') ?? '')
    this.state('ask')
    const app = this.shown?.app
    if (app === undefined) return
    const at = this.nodes.get(this.one(SESSION, DT + 'selected') ?? '')
    if (ask === 'Reveal' && at) await this.connection.reveal(at.app, at.iri)
    if (ask === 'RevealFinding' && this.finding() !== undefined) await this.connection.revealFinding(app, this.finding()!)
    if (ask === 'Survey') await this.survey(app, true)
    if (ask === 'ShowTarget') {
      const turn = this.turns.find((t) => t.quads[0]!.subject.value === this.one(DT + 'turn-grid', C + 'selectedRow'))
      if (turn) await this.select({ app: turn.record.app, iri: turn.record.target })
    }
    const said = this.written.get('layers')?.filter((q) => q.predicate.value === RDF_TYPE)
    for (const { subject } of said ?? []) {
      const on = this.app.store.match(this.nn(SESSION), this.nn(DT + 'layers'), subject as NamedNode).length > 0
      if (on !== this.layersOn.has(subject.value)) {
        await this.connection.ask('layer', app, decodeURIComponent(subject.value.slice((DT + 'layer/').length)), on)
        this.figured = 0
      }
    }
  }
  private layersOn = new Set<string>()

  /** Keep the page and dt:picking together: whichever changed last says; a component picked is selected. */
  private async pick(p: Poll): Promise<void> {
    const wanted = this.one(SESSION, DT + 'picking') === 'true'
    if (wanted !== this.picking) await this.connection.ask('pick', (this.picking = wanted))
    else if (p.picking !== this.picking) {
      this.picking = p.picking
      this.state('picking', p.picking ? this.f.literal('true', this.nn(XSD + 'boolean')) : undefined)
      this.outlined = undefined
    }
    if (p.picked && p.picked.n !== this.picks) {
      this.picks = p.picked.n
      await this.select(p.picked)
    }
  }

  /** Search with the debugger, when the panel was asked to (dt:search). */
  async search(): Promise<void> {
    if (!this.app.store.match(this.nn(SESSION), this.nn(DT + 'search'), this.nn(DT + 'Requested')).length) return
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

  /** Show the component selected in the tree (dt:selected), and outline it, or the finding selected, on the page. */
  async follow(): Promise<void> {
    const picked = this.one(SESSION, DT + 'selected')
    const at = picked === undefined ? undefined : this.nodes.get(picked)
    const area = short(this.one(DT + 'views', C + 'selected') ?? '') as Area
    const finding = area === 'unmanagedTab' ? this.finding() : undefined
    const outlined = finding !== undefined ? `finding ${finding}` : area === 'componentsTab' && at ? picked : undefined
    if (outlined !== this.outlined && !this.picking) {
      this.outlined = outlined
      if (finding !== undefined) await this.connection.ask('outlineFinding', this.shown!.app, finding)
      else await this.connection.ask('highlight', at?.app ?? 0, outlined && at?.iri)
    }
    this.state('finding-shown', this.nn(DT + (this.finding() === undefined ? 'Nobody' : 'Selected')))
    this.state('shown', this.nn(DT + (at ? 'Component' : 'Nobody')))
    if (!at) {
      this.rendered = undefined
      return this.write('statements', [])
    }
    const said = (await this.connection.ask('describe', at.app, at.iri)) ?? []
    this.write('statements', said.flatMap((s, i) => this.statement(s, i)))
    // What it rendered changes only when the page is patched.
    const version = `${picked} ${this.shown?.revision}`
    if (version === this.rendered) return
    this.rendered = version
    const type = said.find((s) => s.predicate === RDF_TYPE)?.value
    const r = await this.connection.ask('rendered', at.app, at.iri)
    this.write('component', [
      this.say(DT + 'component-name', C + 'label', this.one(picked!, LABEL) ?? short(at.iri)),
      this.say(DT + 'component-kind', C + 'label', type ? short(type) : '?'),
      this.say(DT + 'component-iri', C + 'label', at.iri),
      this.say(DT + 'html', C + 'label', r?.html ?? ''),
      this.say(DT + 'rdf', C + 'label', r ? toTurtle([{ quads: r.triples.map(quad) }], { ...NS, ...declaredPrefixes(this.app.store) }) : ''),
      ...(r?.rules ?? []).flatMap((m, i) => {
        const made = `${DT}made/${i}`
        return [this.is(made, RDF_TYPE, DT + 'Made'), this.say(made, DT + 'rule', this.compact(m.rule)), this.say(made, DT + 'layer', m.layer ?? '—'), this.say(made, DT + 'triples', m.triples, 'integer')]
      }),
    ])
  }

  /** Select the component of the element selected in the Elements panel. */
  async fromElements(): Promise<void> {
    const at = await this.connection.selected()
    if (at) await this.select(at)
  }

  /** Select a component of the page: its app shown, the tree open down to it. */
  async select(at: { app: number; iri: string }): Promise<void> {
    if (at.app !== this.shown?.app) {
      this.state('app', this.nn(this.node(at.app)))
      await this.step()
    }
    const name = this.nodeName(at.app, at.iri)
    if (!this.nodes.has(name) && this.one(SESSION, DT + 'filter') !== undefined) {
      // The filter hides it.
      this.state('filter')
      await this.step()
    }
    if (!this.nodes.has(name)) return
    const parents: string[] = []
    for (let n = this.one(name, DT + 'parent'); n; n = this.one(n, DT + 'parent')) parents.push(n)
    this.open(parents)
    this.state('selected', this.nn(name))
    this.set(DT + 'views', C + 'selected', this.nn(DT + 'componentsTab'))
    await this.follow()
    this.app.flush()
    this.app.renderer.host.querySelector('[role=treeitem][aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' })
  }

  private node = (app: number) => `${DT}app/${this.session}/${app}`
  private nodeName = (app: number, iri: string) => `${DT}node/${app}/${encodeURIComponent(iri)}`
  private compact = (iri: string) => compactIri(iri, { ...NS, ...declaredPrefixes(this.app.store) })
  private depth(i: number): number {
    let d = 0
    for (let at = this.tree[i]!.parent; at !== undefined; at = this.tree[at]!.parent) d++
    return d
  }
  private open(nodes: string[]) {
    const open = nodes.map((n) => this.is(DT + 'tree', C + 'expandedNode', n)).filter((q) => !this.app.store.has(q))
    if (open.length) this.app.runtime.apply({ remove: [], add: open })
  }

  /** Say one thing about a node, in place of what was said. */
  private set(subject: string, property: string, value?: Quad['object']) {
    const old = this.app.store.match(this.nn(subject), this.nn(property), null)
    if (value ? old.length === 1 && old[0]!.object.equals(value) : !old.length) return
    this.app.runtime.apply({ remove: old, add: value ? [this.f.quad(this.nn(subject), this.nn(property), value)] : [] })
  }
  /** The same about the session. */
  private state = (property: string, value?: Quad['object']) => this.set(SESSION, DT + property, value)

  // --- interactions ------------------------------------------------------------------------------------

  private showTurn(row: string | undefined) {
    if (row === this.turnShown) return
    this.turnShown = row
    const turn = this.turns.find((t) => t.quads[0]!.subject.value === row)?.record
    this.state('turn-shown', this.nn(DT + (turn ? 'Selected' : 'Nobody')))
    this.write('turn', [
      ...(turn?.changes ?? []).flatMap((c, i) => {
        const at = `${DT}triple/${i}`
        return [
          this.is(at, RDF_TYPE, DT + 'Triple'),
          this.say(at, DT + 'sequence', i, 'integer'),
          this.say(at, DT + 'sign', c.added ? '+' : '−'),
          this.say(at, DT + 'subject', this.text(c.subject)),
          this.say(at, DT + 'predicate', this.text(c.predicate)),
          this.say(at, DT + 'object', this.text(c.object)),
        ]
      }),
      ...(turn?.tried ?? []).flatMap((r, i) => {
        const at = `${DT}tried/${i}`
        return [
          this.is(at, RDF_TYPE, DT + 'Tried'),
          // Those that asked for something first.
          this.say(at, DT + 'sequence', r.added || r.removed ? i : i + 1000, 'integer'),
          this.say(at, DT + 'reaction', this.compact(r.reaction)),
          this.say(at, DT + 'change', change(r.added, r.removed)),
          this.say(at, DT + 'ms', r.ms.toFixed(2), 'decimal'),
        ]
      }),
    ])
  }

  // --- the query's words: the page's prefixes, classes and properties, for its editor and results ---------

  private async vocabulary(app: number): Promise<void> {
    if (this.vocabularyOf === this.node(app)) return
    this.vocabularyOf = this.node(app)
    const v = await this.connection.ask('vocabulary', app)
    this.write('vocabulary', [
      ...(v?.prefixes ?? []).flatMap(([prefix, ns]) => [this.say(`${DT}prefix/${encodeURIComponent(prefix)}`, NS.sh + 'prefix', prefix), this.say(`${DT}prefix/${encodeURIComponent(prefix)}`, NS.sh + 'namespace', ns)]),
      ...(v?.terms ?? []).filter((t) => !this.known.has(t.iri)).flatMap((t) => [this.is(t.iri, RDF_TYPE, t.type), ...(t.label ? [this.say(t.iri, LABEL, t.label)] : [])]),
    ])
  }

  // --- not made by Semblance ----------------------------------------------------------------------------

  private finding(): number | undefined {
    const row = this.one(DT + 'finding-grid', C + 'selectedRow')
    return row?.startsWith(DT + 'finding/') && this.shown ? Number(short(row)) : undefined
  }

  private async survey(app: number, anew: boolean): Promise<void> {
    const s = await this.connection.ask('survey', app, anew)
    this.surveyed = app
    this.state('surveyed', this.nn(DT + (!s || s.state === 'asked' ? 'Looking' : s.state === 'done' ? 'Done' : 'Unavailable')))
    if (s?.state !== 'done') return
    this.write(
      'findings',
      s.findings.flatMap((x, i) => {
        const at = `${DT}finding/${i}`
        return [
          this.is(DT + 'findings', NS.tree + 'member', at),
          this.is(at, RDF_TYPE, DT + 'Finding'),
          this.say(at, DT + 'sequence', i, 'integer'),
          this.say(at, DT + 'path', x.path),
          this.is(at, DT + 'category', CATEGORY_IRI[x.category as keyof typeof CATEGORY_IRI]),
          this.say(at, DT + 'reason', x.reason),
          this.say(at, DT + 'elements', x.elements, 'integer'),
          ...(x.near ? [this.say(at, DT + 'near', this.compact(x.near))] : []),
          ...(x.allowed ? [this.say(at, DT + 'allowed', x.allowed)] : []),
        ]
      }),
    )
  }

  // --- performance --------------------------------------------------------------------------------------

  private async figures(app: number): Promise<void> {
    if (Date.now() - this.figured < FIGURES_MS) return
    this.figured = Date.now()
    const x = await this.connection.ask('figures', app)
    if (!x) return
    const stat = (name: string, value: number | undefined) => (value === undefined ? [] : [this.say(DT + name, C + 'value', value, Number.isInteger(value) ? 'integer' : 'decimal')])
    const mib = (bytes?: number) => bytes && Math.round((bytes / 2 ** 20) * 10) / 10
    this.write('figures', [
      ...stat('st-triples', x.triples),
      ...stat('st-derived', x.derived),
      ...stat('st-elements', x.elements),
      ...stat('st-runs', x.ruleRuns),
      ...stat('st-wasm', mib(x.wasmBytes)),
      ...stat('st-heap', mib(x.heapBytes)),
      ...x.rules.flatMap((r, i) => {
        const at = `${DT}cost/${encodeURIComponent(r.rule)}`
        return [
          this.is(DT + 'costs', NS.tree + 'member', at),
          this.is(at, RDF_TYPE, DT + 'Cost'),
          this.say(at, DT + 'sequence', i, 'integer'),
          this.say(at, DT + 'rule', this.compact(r.rule)),
          this.say(at, DT + 'runs', r.runs, 'integer'),
          this.say(at, DT + 'ms', r.ms.toFixed(1), 'decimal'),
        ]
      }),
    ])
    const name = (iri: string) => `${DT}layer/${encodeURIComponent(iri)}`
    const layers = x.layers ?? []
    this.state('layered', x.layers && this.nn(DT + 'Done'))
    this.write('layers', [...this.list(DT + 'layer-chips', C + 'options', layers.map((l) => name(l.iri))), ...layers.flatMap((l) => [this.is(name(l.iri), RDF_TYPE, DT + 'Layer'), this.say(name(l.iri), LABEL, l.label)])])
    // A person's own changes are made by the chips: what is on is said only where it differs from the page.
    this.layersOn = new Set(layers.filter((l) => l.on).map((l) => name(l.iri)))
    const said = this.app.store.match(this.nn(SESSION), this.nn(DT + 'layers'), null)
    const add = [...this.layersOn].filter((l) => !said.some((q) => q.object.value === l)).map((l) => this.is(SESSION, DT + 'layers', l))
    const remove = said.filter((q) => !this.layersOn.has(q.object.value))
    if (add.length || remove.length) this.app.runtime.apply({ add, remove })
  }

  // --- records --------------------------------------------------------------------------------------------

  private showTree(app: number, all: ComponentNode[], filter: string) {
    const name = (i: number) => this.nodeName(app, all[i]!.iri)
    const kept = new Set<number>()
    all.forEach((n, i) => {
      if (![n.label ?? '', n.type ? short(n.type) : '', n.iri].some((x) => x.toLowerCase().includes(filter))) return
      for (let at: number | undefined = i; at !== undefined && !kept.has(at); at = all[at]!.parent) kept.add(at)
    })
    const tree = [...kept].sort((a, b) => a - b)
    this.nodes = new Map(tree.map((i) => [name(i), { app, iri: all[i]!.iri }]))
    this.write(
      'tree',
      tree.flatMap((i) => {
        const n = all[i]!
        return [
          this.is(name(i), RDF_TYPE, DT + 'Node'),
          this.is(name(i), DT + 'parent', n.parent === undefined ? DT + 'root' : name(n.parent)),
          this.say(name(i), LABEL, n.label || short(n.iri)),
          this.say(name(i), DT + 'iri', n.iri),
          ...(n.type ? [this.say(name(i), DT + 'kind', short(n.type))] : []),
        ]
      }),
    )
    if (filter) this.open(tree.flatMap((i) => (all[i]!.parent === undefined ? [] : [name(all[i]!.parent!)])))
  }

  private text(t: TermRecord): string {
    return t.kind === 'iri' ? this.compact(t.value) : t.list ? `( ${t.list.map((x) => this.text(x)).join(' ')} )` : t.kind === 'blank' ? '[ … ]' : `"${t.value}"${t.language ? '@' + t.language : ''}`
  }

  private statement(s: Statement, i: number): Quad[] {
    const at = `${DT}statement/${i}`
    return [this.is(at, RDF_TYPE, DT + 'Statement'), this.say(at, DT + 'predicate', this.compact(s.predicate)), this.say(at, DT + 'object', this.text(s))]
  }

  private turn(t: TurnRecord): Quad[] {
    const at = `${DT}turn/${this.session}/${t.sequence}`
    return [
      this.is(at, RDF_TYPE, DT + 'Turn'),
      this.is(DT + 'turns', NS.tree + 'member', at),
      this.say(at, DT + 'sequence', t.sequence, 'integer'),
      this.say(at, DT + 'event', short(t.type)),
      this.say(at, DT + 'target', short(t.target)),
      this.is(at, DT + 'result', DT + (t.added || t.removed ? 'Changed' : t.tried.length ? 'NoChange' : 'NoReaction')),
      this.say(at, DT + 'change', change(t.added, t.removed)),
      this.say(at, DT + 'runs', t.runs, 'integer'),
      this.say(at, DT + 'ms', t.ms.toFixed(1), 'decimal'),
    ]
  }
}
