# Remembering state, ontologically

Status: **implemented** (`ontology/layers/persistence.ttl`, `src/persistence.ts`;
the site's own policies are in `demo/app.ttl`), but for `per:Pod`, which is not
built. Covers what to remember, where, under whose control, and how to audit
it, all as graph data. Written first as the proposal; the decisions it asked
for are at the end.

## The idea in one paragraph

What is remembered is a **policy**, a node in the graph like any other. It
says *which triples* (a subject and properties, or a CONSTRUCT), *where*
(a scope: this tab's session, this device, an origin database, later a pod or
server) and *whether it is on* (`per:enabled`, itself graph state, so a
checkbox can control it). A host effect, like the benchmark runner, watches
input-graph deltas. It writes the covered triples to the scope's storage and
puts them back before the first projection on the next load. Policies are
data, so they show up in the inspector, shapes validate them, and a
change log records what was remembered and why.

## Vocabulary (`per:` = `https://semblance.dev/ns/persistence#`)

| term | meaning |
|---|---|
| `per:Policy` | Something to remember. |
| `per:scope` | `per:Session` (sessionStorage: this tab, until closed), `per:Device` (localStorage: this browser profile), `per:Database` (IndexedDB: larger, structured), `per:Pod` (not built: a Solid pod / server, shared across devices). |
| `per:acrossTabs` | `xsd:boolean`, default false. In a scope other tabs share (`per:Device`): a tab already open takes what another tab stores under the policy, as one change, when it is stored. Without it an open tab keeps its own until it is reloaded. |
| `per:enabled` | `xsd:boolean`. Default true. Graph state, so a switch can control it. |
| `per:subject` + `per:properties` | The simple form: these properties of this node. Restoring brings back these and nothing else that storage holds. |
| `per:construct` | The general form: a SPARQL CONSTRUCT over the input and derived graphs whose result is remembered. Restoring writes it back to the input graph, the same contract as a reaction's `beh:inserts`. Only what its template can produce comes back: name the predicates (`?n c:ratio ?r`), since a variable one (`?n ?p ?o`) covers any triple. |
| `per:forgets` | Optional CONSTRUCT of what to remove before restoring (default: the current values of what is restored). |
| `per:retention` | Optional `ret:Within` (`tree:value "P30D"`), measured from each stored triple's age: what was stored (or last changed) longer ago is not restored. Its `ret:onExpiry` says where it goes: `ret:Offload` (the default) sets it aside in the same storage, counted on the policy's horizon and brought back by `ret:recall` (Show older); `ret:Drop` removes it, counted too. `ret:announce true` announces the first of either in a session. A duration alone (`"P30D"`) is short for a `ret:Within` with `ret:Drop`. See [docs/RETENTION.md](docs/RETENTION.md) §8.9. |
| `per:sensitive` | On a property: never remembered (password values, tokens). A shape rejects a policy covering one. |
| `per:version` | Stored with each write. A policy whose shape or version changed discards stale state instead of applying it. |

## Examples

**The inspector's windowing state.** Whether the Inspector is detached, and
where its window is, remembered on this device. A switch on the Playground
turns it off and on.

```turtle
ui:rememberInspectorWindow a per:Policy ;
    rdfs:label "Remember the inspector window" ;
    per:scope per:Device ;
    per:enabled true ;
    per:construct """
CONSTRUCT { ui:inspectorTab c:detached ?d . ?w c:x ?x ; c:y ?y ; c:width ?wd ; c:height ?h ; c:windowState ?s }
WHERE {
  OPTIONAL { ui:inspectorTab c:detached ?d }
  OPTIONAL { ?w prov:wasDerivedFrom ui:inspectorTab .
             OPTIONAL { ?w c:x ?x } OPTIONAL { ?w c:y ?y } OPTIONAL { ?w c:width ?wd }
             OPTIONAL { ?w c:height ?h } OPTIONAL { ?w c:windowState ?s } }
}""" .

ui:rememberInspectorWindowSwitch a c:ToggleSwitch ;
    c:label "Remember the inspector window" ;
    c:controls ui:rememberInspectorWindow ; c:property per:enabled .
```

Windows minted from tabs have deterministic IRIs. A restored `c:x` lands on
the same window the next time it is detached.

**How the site looks, per device; what belongs to the tab, per tab** (the site's
own, `demo/app.ttl`). The theme, contrast, density, motion and colour scheme are
the visitor's on this device: a new tab or a later visit opens in them, and a tab
already open follows a choice made in another. Private mode is for sharing one
tab's screen, and the language is the address's (a link opens in it), so both
stay with their tab.

```turtle
ui:rememberDisplay a per:Policy ; per:scope per:Device ; per:acrossTabs true ;
    per:subject ui:shell ; per:properties ( mot:preference sty:contrast sty:density sty:theme ) .
ui:rememberColorScheme a per:Policy ; per:scope per:Device ; per:acrossTabs true ;
    per:subject ui:app ; per:properties ( sty:colorScheme ) .
ui:rememberPrivacy a per:Policy ; per:scope per:Session ;
    per:subject ui:shell ; per:properties ( prv:privacy ) .
ui:rememberLanguage a per:Policy ; per:scope per:Session ;
    per:subject ui:app ; per:properties ( l10n:language ) .
```

**Whole classes**, e.g. every window's geometry:

```turtle
ui:rememberWindows a per:Policy ; per:scope per:Device ;
    per:construct """CONSTRUCT { ?w c:x ?x ; c:y ?y } WHERE { ?w a c:Window ; c:x ?x ; c:y ?y }""" .
```

## Auditing

Two kinds of history, both LDES, both already in the model's grain:

1. **Interactions**: `beh:ChangeLog` exists. A policy can remember it:
   `per:construct` over its members, bounded by its own retention policy, at
   `per:Session` or `per:Database`. Reloading then keeps the Change log and the
   Activity statistics: an audit trail across reloads.
2. **Remembered state**: `per:StateLog`, a second `ldes:EventStream`. Each
   write is a member saying which policy, which scope, the triples' size, a
   `prov:generatedAtTime`, and `prov:wasInformedBy` the change-log event that
   caused it. Each restore is a member too. "Current state" for position and
   size is the last member per policy. "How it got there" is the chain of
   members, joined to the change log by provenance.

A `c:PolicyList` component would show every policy: scope, on/off, stored
size, last written, a "Forget" button (a reaction clearing that policy's
storage). It also has a back side, like every view.

## How it runs (no engine change)

- **Boot**: load the app graph, then for each enabled policy read its scope,
  check `per:version` (and the shapes), apply the stored triples as one delta,
  then project. No flicker; the first render already has the state.
- **Before the first paint**: a server-rendered page can't wait for that. A policy
  over a hooked property of the document or the mounted root, in a scope with a
  `per:webStorage` (a synchronous store: not `per:Database`), is put back by an
  inline script in the page's head (`src/web/remembered.ts`, docs/SSR.md). It
  reads the store the policy's scope names, so a policy moved to `per:Device`
  is painted in a new tab as the client will restore it.
- **Across tabs**: a backend that hears other tabs' writes (`Backend.watch`;
  Web Storage's `storage` event) lets a `per:acrossTabs` policy restore what
  another tab stored, as one change through the runtime, recorded as a
  `per:Restore` and not written back.
- **Write**: a runtime listener on input deltas. A delta that touches a
  policy's subject and properties, or for `per:construct` policies the
  predicates the query mentions, schedules that policy's write in idle time,
  debounced: re-run the CONSTRUCT, serialize as N-Triples, store, and append a
  `per:StateLog` member.
- **Turning a policy off** clears its storage. The `per:enabled` triple
  itself lives in a meta-policy at `per:Device`, so the switch's own state is
  remembered.
- **A policy no longer declared** (renamed, removed, or on a page that is gone)
  leaves its keys behind. Once every graph the app declares has loaded
  (`runtime.graphsLoaded`), in idle time, once per page load, the effect sweeps
  them: a name no page of the app has declared for 30 days (`SWEEP_GRACE_MS`,
  `sweep: { graceMs }`) goes, unless another page of the app is open. Each
  storage keeps a record of when each stored name was last declared
  (`<prefix>~declared`). Only keys under the effect's own prefix are swept, and
  of those only what is remembered state: the prefix is the app's namespace
  (two apps on one origin give each its own `prefix`). `sweep: false` turns it
  off. See docs/RETENTION.md §8.11.

## Decided

1. A policy without `per:scope` is `per:Session`: nothing survives closing the
   tab without asking.
2. Remembering the change log is opt-in: the site's `ui:rememberChangeLog` is
   `per:enabled false`, with a switch to turn it on.
3. `per:Pod` (Solid) fits, since the stored form is already RDF, but it is not
   designed or built yet.
