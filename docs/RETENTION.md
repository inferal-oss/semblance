# Bounded memory and retention

**How an app uses it: §8.** What is built and what is not: §7. Owned data out of memory, designed and
being built: §9. The rest is the survey and the design behind it: everything in Semblance that grows
with time, use or history (measured on `main` at 4727466), sorted into what may be dropped and what
may not, and the decisions on how it is bounded (§6, agreed on 2026-11-16).

The goal, in one line: **memory is bounded and retention is not forever, but a person never finds
their data silently gone.**

## 1. Three kinds of state

Everything that grows falls into one of three classes, and each class has its own rule.

| class | what it is | examples | the rule |
|---|---|---|---|
| **Data** | what the app or the person owns | todos, documents, sheet cells, settings, kept files, a chat, pending writes to a remote store, remembered state in storage | **Never dropped by retention.** Bounded only by the person's own deletions, and by quotas, which must be surfaced, never absorbed. |
| **History** | a record of what happened | the change log, undo and redo, `per:StateLog`, `src:SyncLog`, `net:Capture`, the stall log, palette recents, announcements | **Bounded by a policy in the graph**, with a way out: what leaves is counted, said, and where it matters archived or asked about first. |
| **Derived and ephemeral** | anything rebuildable from data and rules, or that only means something now | renderings (`urn:semblance:derived:*`), the engine's refs and parked work, the HTML index, view state, provenance, caches, term dictionaries, wasm memory, hover, focus, drag and rendered geometry | **Evicted freely**, by budget, since it can be rebuilt. The cost of eviction is time, never content. Ephemeral state is replaced in place and never accumulates. |

A fourth question cuts across all three: **where the bound lives.** Ground rule 1 says the graph says
what, and the host does it. Today some bounds are in the graph (`ldes:amount` on the change log),
some are in the graph but ignored (the state and sync logs), and many are constants in host code.

## 2. What was measured

Two measurements: a probe run through the test queue on the WAT store (the soak test's harness), and
the dev server in Chromium, read through the site's own status bar and SPARQL workbench.

**The shell soak is flat.** The soak test's six interactions, 6,000 events: once the change log
reaches its bound (200), triples (~181k), engine refs (~56k), index nodes (~6.6k) and views stay flat.
The engine's term count oscillates between 80k and 113k, because idle `collect` works. **Wasm memory
rises from 66.6 to 99.9 MiB in the first 1,000 events and stays there.** That is the high-water
mark, and it is never returned.

**Visiting every page multiplies everything by seven, permanently.** 58 pages (home, the reference,
every docs section, component group and example), three passes:

| | triples | engine refs | index nodes | terms | wasm |
|---|---|---|---|---|---|
| start | 147k | 25k | 475 | 79k | 67 MiB |
| after pass 1 | 1,105k | 951k | 151k | 324k | 506 MiB |
| after pass 3 | 1,105k | 951k | 151k | 327k | 506 MiB |

The document stays at 262 elements, because hidden switch cases leave it (`c:caseRetention`). Their
renderings, parked work and set-aside elements stay. The growth is bounded by the size of the site,
not by the number of visits. That is fine for a docs site and unbounded for an app whose pages are
data: a page per record, a document per tab.

In the browser the same walk takes the store from 228k to about 1M triples, and the JS heap from 157
to 530–620 MB. By graph after four passes: `derived:screen` 758k, `derived:text` ~110k, views 38k,
events 2k, persistence 723, perf ~585, rendered 40–67. `derived:text` still grows by 4–6k triples a
pass: the text projection renders more components each pass (`sem:renders` 2,808 → 3,355). That
looks like warm-up rather than per-visit residue, but it had not levelled off after five passes.

**What the guards cover.** `test/soak.test.ts` asserts that triples, the engine's, index's,
renderer's and views' footprints, and the log length stay flat over 2,772 events on one page.
`test/cost.test.ts` asserts that the work per interaction does not grow with 300 more items and 250
more events. `test/visit-cost.test.ts` asserts that a click after visiting every page costs what it
costs fresh. None of them measures term counts, wasm memory, the JS heap, host-side caches, the
footprint of a long visit (only its click cost), storage, or the other stores (N3, hybrid).

## 3. The sweep

Bound "graph" means a policy in the graph that the code honours. Bound "host" means a constant or
option in code. "-" means nothing bounds it.

### 3.1 History: logs and streams

| item | grows with | bound today | where | lost when dropped | gap |
|---|---|---|---|---|---|
| `beh:ChangeLog` (`src/behaviour/events.ts` `expired`) | every recorded event: keystrokes, clicks, timer firings, raised events | `beh:LatestMembersPolicy` `ldes:amount 200` | graph | inspection, Activity, **undo** | No policy means unbounded. `ldes:DurationAgoPolicy` is checked only on append, against `Date.now()` rather than the bus clock. The retained-member index is read once, so members added later by a restore or another writer never retire. |
| Undo and redo (`beh:asserted`/`beh:retracted` on log members, `beh:undone`) | undoable reactions | **the change log's 200**, shared with every recorded event in the app | graph, but indirect | the ability to undo | See §4.1. |
| `per:StateLog` (`src/persistence.ts` `record`) | every write and restore | 100 | **host**: the graph's `ldes:amount 100` is not read | inspection | Make it honour the graph. |
| `src:SyncLog` (`src/remote.ts`) | every sync step | `opts.logSize ?? 100` | **host**: the graph's `ldes:amount` is not read | inspection | Make it honour the graph. |
| `sem:StallLog` (`src/behaviour/stall.ts`) | stalls | `ldes:amount 50` | graph, with side buffers of 16 and 32 in host code | inspection | - |
| `net:Capture` (`src/network.ts`) | fetches, sockets, spans | `ldes:amount 250`, 16,384-char previews | graph, with a fallback of **Infinity** in host code | inspection | An entry retired while still in flight gets its response re-added under subjects no longer tracked: orphan triples that `clear()` does not reach. Reading a whole streaming body never resolves and buffers without limit (latent; the demo has no HTTP sources). |
| `iv:deltaLog`, view history (`src/view/runtime.ts`) | ticks that changed a view | the stream's `ldes:amount`, default 12 | graph, with a host default | "since" readers | Each tick mints a new IRI, which feeds the term tables below. |
| Palette recents (`c:RecentRun`) | runs | `c:recentLimit`, default 5 written into the query | graph | a convenience | - |
| Announcement toasts (`ann:RecentAnnouncements`) | announcing events | `c:limit` (3) over retained members; 50 in the function walk | graph and host | ephemeral | **Dismissing a toast writes `<region>/~ann-N c:open false` into the input graph, and nothing ever removes it**: one triple per dismissal, forever. |
| Source server step log (`src/node/source-server.ts`) | steps | count, `logSize ?? 1000` | host | resume (falls back to a reset snapshot) | Bounded by count, not bytes. POST bodies have no size limit. |
| Demo streams: `dx:orders` | the dashboard's feed buttons | - | - | demo data | No policy. `wh:movements` is a ledger, unbounded on purpose and reset explicitly: the right call for owned data. |

### 3.2 Data: storage and owned resources

| item | grows with | bound today | where | risk |
|---|---|---|---|---|
| Remembered state (`per:Policy`, `src/persistence.ts`) | use: `ui:rememberChat` grows with the conversation | the browser's quota | - | **A full storage deletes the remembered state.** A whole write calls `removeStored` before `set`. `set` can throw `QuotaExceededError`; it is not caught, and `dirty` is already cleared. The state stays in memory until reload, then it is gone. |
| `per:retention` | - | time since the **last write** (not the data's age), all or nothing per policy | graph | Expired blobs are skipped by the pre-paint script but not deleted. Keys of policies no longer declared are never swept. |
| Kept files (`src/files.ts` `restoreKept`) | uploads kept in IndexedDB | SHACL caps on `fx:store`; none on `blk:Uploads` | graph | **Suspected loss**: `restoreKept` frees every stored file whose node is not in the store when Files attaches. On a server-rendered page whose first graphs do not include the files graphs, the nodes arrive later (`loadRest`, `restoreAdded`). Needs a test to confirm. |
| Remote write queue (`src/remote.ts`) | ticks while the store is unreachable | the person's own writes; in memory, `src:PendingWrites` (`ret:Latest 100`) | graph | Pending writes are owned data. Each is stored before it is sent and removed once answered; the next page sends what is left first (the store recognises a write's id). Memory holds the latest 100's statements, storage the rest. A write storage refuses waits in memory and is counted (`src:unsaved`). Built: §7. |
| Owned mints from events (blocks `~b-<event>`, marks, files, todos) | person's actions | the person's deletions | - | Correctly **not** removed when the event that minted them retires. Any future "closure of a member" must not reach them by IRI prefix. |

### 3.3 Derived: engine, index, views, stores

| item | grows with | bound today | where | gap |
|---|---|---|---|---|
| Renderings of hidden pages and cases: derived triples, refs, parked work, set-aside elements, islands in detached cases | **pages visited** | the size of the site | - | The biggest item by far (×7 in §2). `c:caseRetention` decides only what stays in the document, not what stays in memory. |
| Anticipated sections (`sem:anticipates` on `ui:nav`) | idle time | every top-level section | graph, but no eviction | Owner `''` is never forgotten, so every section is evaluated and kept even if never visited. |
| All page graphs (`demo/main.ts` `loadRest`) | idle time after first paint | the size of the site | - | Graphs are never unloaded (`Runtime.load`, no unload). Turtle source texts are kept in JS for sandboxes. |
| Provenance (PROV-O per rule and focus) | - | replaced per pair | engine | Bounded, but it adds ~9+ triples per pair, so it scales the item above. |
| Text projection (`derived:text`) | visits | the size of the site | - | Kept alongside the screen projection, and still growing after five passes in the browser. |
| WAT and Rust wasm memory | peak live state | high-water mark | - | **Never shrinks.** WAT's allocator only grows, and Rust's heap says so. Free lists reuse space but never return it. |
| Engine term dictionary | distinct terms | collected in idle at `termCount > 1.5 × live + 1000` | host | Never collected on the server: `src/server/warm.ts` never calls `maintain`, and query text from URLs becomes literals. So it grows with each distinct URL served. |
| Host term caches (`rdf-engine/host/store.ts` `iris`, `literals`) | terms looked up | entries dropped by freed id | host | An IRI looked up without interning that the engine does not know keeps its entry forever. |
| N3 entity dictionary (`n3` `_ids`/`_entities`) | distinct terms | copied in idle at `terms > 1.5 × live + 5,000`; `compact()` at once | host | N3 never frees ids. This is the N3 store and the hybrid's mirror. The shell soak measured some 130 new terms an event before the copy. |
| Oxigraph and hybrid dead versions | deletions | rebuild at 5,000 or half of live, hybrid **only in idle** | host | With no idle time, unbounded. |
| `RuleContext.names` (`src/engine/context.ts`) | IRIs a function rule read | until rules change | host | Grows with every subject ever read, retired members included. |
| `Runtime.ownWarmth` | nodes walked in idle | cleared on `sem:warm` changes | host | Keys of nodes that are gone stay. |
| `HtmlIndex.consumers` | renderers | - | host | No unregister: a disposed island's or renderer's dirty set keeps receiving marks. |
| Exact-dependency cache (`src/engine/exact.ts`) | distinct rule texts | - | host | Keyed on N3's module-level factory for N3, Oxigraph and hybrid, so it never dies; it grows with live-edited rules. |
| `clipboardTexts` (`events.ts`) | rich-text documents copied from | - | host | One text projection per document, kept and stepped every tick. |
| `idleCompiledProfiles` (`rdf-engine/host/engine.ts`) | idle compilation | - | host | Push-only (opt-in `compile: 'idle'`). |
| View operator state | inputs | inputs only; `iv:maxState` designed, not built | - | `GROUP_CONCAT` and `DISTINCT` keep a value map per group. |
| Capped caches: rules (4096), sparql-reads (256), prepared queries (512), Jelly lookups, sandboxes (8 mounted) | - | fixed | host | Fine as they are. They are listed so the inventory is whole. |

### 3.4 Ephemeral: replaced in place

Hover, focus, pointer, drag (`dnd:Current`), rendered geometry (`rnd:`, at most 1,000 records,
forgotten on unmount), validation results, timers, clipboard and pick requests: all are replaced, not
accumulated. What remained were small leftovers: retirement did not clean the references other nodes
held to a retired member (`beh:previous` on the oldest member, `beh:raisedBy`, `beh:continued`,
`beh:undone`, `dnd:refusedBy`, `sem:lastHang`, and `prov:wasInformedBy` on the sync and state logs).
Each was bounded to one per node, but each dangled. A retirement now takes them with the member
(`ret:Reference`, §8.10).

## 4. Where the code confuses the classes

1. **Undo is history kept on the change log.** Undo depth is whatever survives the log's bound, and
   the bound was chosen for something else: the log's comment trades "history for per-event cost of
   the views that aggregate it". Every recorded event takes a slot: a keystroke, a tab click, a timer
   firing, a stall report. So unrelated activity silently shortens a person's undo. A typing run is
   one undo step but many members, and when its first member retires the whole step goes. Undo is
   also global: `beh:UndoLatest` undoes the newest undoable change anywhere. Nothing tells the person
   that undo has reached its horizon.
2. **The RDF editor's `c:diff` uses history as a baseline.** "Added" and "removed" rows are derived
   from the log's recorded statements. As members retire, removed rows vanish and the baseline shifts
   silently. It also reads every component's changes, not just its own document's.
3. **Persisting the change log drops its undo.** `ui:rememberChangeLog` saves members, not their
   statement nodes or `beh:undone`. After a reload, SPARQL `UndoLatest` marks a member undone and
   changes nothing, while the function twin skips it. That is likely a parity break (untested).
4. **Remembered state treats a write as a replacement of history.** It is deleted before the new copy
   is written, so a failed write loses data (§3.2).
5. **Kept files treat "not loaded yet" as "gone"** (§3.2, suspected).
6. **Rendered pages are derived but kept like data**: never evicted, so a long visit holds the whole
   site's renderings (§2).
7. **Pending remote writes are data held like a cache**: in memory, never persisted. (Fixed: they
   are kept in storage until the store answers them, §7.)

## 5. Design

### 5.1 Retention as ontology

One vocabulary for every bounded thing, instead of one-offs. Streams already use LDES
(`ldes:retentionPolicy` on a `tree:Node`, `beh:LatestMembersPolicy`, `ldes:DurationAgoPolicy`). The
proposal keeps that for streams and generalizes it to anything retained, in a small `ret:` layer
(`ontology/layers/retention.ttl`):

```turtle
# What is retained, and by which policies (a stream's view, a projection, an undo history, a store).
ret:policy      a owl:ObjectProperty ; rdfs:range ret:Policy .   # ldes:retentionPolicy ⊑ ret:policy

# What a policy keeps. Several policies: kept while any keeps it (LDES semantics), within any ret:Budget.
ret:Latest            rdfs:subClassOf ret:Policy .   # ldes:amount (beh:LatestMembersPolicy ⊑ ret:Latest)
ret:Within            rdfs:subClassOf ret:Policy .   # a duration (ldes:DurationAgoPolicy ⊑ ret:Within)
ret:Budget            rdfs:subClassOf ret:Policy .   # ret:maxTriples / ret:maxBytes: a cap, evicting by ret:order
ret:UntilAcknowledged rdfs:subClassOf ret:Policy .   # kept while nothing states ret:acknowledged
ret:pinned            a owl:DatatypeProperty .       # on an item: always kept (a person kept it)

# What happens to what leaves.
ret:onExpiry  a owl:ObjectProperty .   # ret:Drop | ret:Archive | ret:Compact | ret:Ask
ret:archive   a owl:ObjectProperty .   # where: a per: scope, a src:Source, or ret:Download (Jelly)
ret:otherwise a owl:ObjectProperty .   # what ret:Ask does when nobody answers

# What the person and the app can see: maintained by the effect that retires, one node per retained thing.
ret:Horizon .  ret:dropped , ret:archived (counts) ; ret:oldestKept (time) ; ret:archivedTo .
```

As built (§7, §8.1), the vocabulary differs from this sketch where the decisions of §6 or the code
found a better place for a term:

| designed | built |
|---|---|
| `ret:Latest`, `ret:Within`, `ret:UntilAcknowledged`, `ret:onExpiry`, `ret:Drop`, `ret:Horizon` | as sketched |
| `ret:Archive` | `ret:Offload`: what leaves goes to this browser's storage and is recalled into the live graph (§6.2) |
| `ret:pinned` | as sketched, on a stream's member (§8.1) |
| `ret:members` (a shape) | **not added.** `ret:having` (a member has one of the given properties) is the selection the one policy that needed it uses: `beh:UndoRetention`, whose shape (§6.1) was "has `beh:asserted` or `beh:retracted`". A selection by class or value is a property the stream's owner states on the member as it appends it (ground rule 2: put the input in the graph), then `ret:having` it. A shape would need a SHACL evaluator over the store, where today shapes are checked by rules, and an evaluation per member. |
| `ret:Budget` (`ret:maxTriples`, `ret:maxBytes`) | **not added.** The memory a page may use is `ret:MemoryBudget`, measured and answered by the pressure effect (§6.3); §6 decided that the renderings' budget is part of it, which was `ret:Budget`'s place on a projection. A size bound on one stream is not one either: a member's size changes after it is appended (a network entry gains its response, a change-log member its recorded change in the same write), so it could only be kept by measuring the members' closures again, against constant cost. A stream is bounded by count (`ret:Latest`), and a member's size by its owner (network previews are capped at 16,384 characters). `iv:maxState` (`docs/IVM.md` §8.1), when built, bounds a view's own state. |
| `ret:Compact` | **not added.** What it stood for is built under other names: for undo, the checkpoint is where history starts (`beh:HistoryStarts`, a disabled Undo says so, §8.3); for remembered state, the base and its chunks are the persistence effect's own storage; and the summary of what left a stream is its horizon (`ret:dropped`, `ret:offloaded`, `ret:oldestKept`). A fold of a stream's own figures over what left is a maintained view's or a reaction's work, not an exit. |
| `ret:Ask`, `ret:otherwise` | **not added.** §6 decided that callbacks are the last line of defence: a policy decides, then reactions to `ret:Pressure`, then `onRetention`. The history that must be asked about is offloaded history the browser refuses to store, and that is asked (`onRetention`, `reason: 'storage'`, §8.6), with the default stated there (the oldest of what waits beyond twice the bound is dropped, counted and announced). A policy that asks would leave its decision to the host, the reverse of that order. |
| `ret:policy` | `ldes:retentionPolicy`, on a stream's view, as LDES has it |

What this would replace or absorb:

- `beh:LatestMembersPolicy` and `ldes:DurationAgoPolicy` stay as they are, with `ret:` superclasses
  for the code to read.
- The hard-coded 100s in the state and sync logs read their graph policy.
- `per:retention` becomes a `ret:Within` on a `per:Policy`, measured from the data's age, not the
  last write.
- Toasts become `ret:UntilAcknowledged` for errors and `ret:Latest` for the rest.
- `c:caseRetention` keeps its job (what stays in the document) and gains a sibling for memory (§5.3).
- `iv:maxState` is a `ret:Budget` on a view.

One effect enforces it for every stream: "retire what the policies no longer keep", fed by appends
and the clock. That is the operator `docs/IVM.md` §7.2 already describes. Retirement also removes
references to the member it retires (§3.4, built as `ret:Reference`, §8.10).

### 5.2 Never "my data disappeared"

Before something a person could miss leaves, it goes through one of four exits. The class decides
the default; the policy can say otherwise.

- **Archive.** What leaves is written somewhere first: a `per:` scope (IndexedDB), a remote
  `src:Source`, or a Jelly file the person downloads (the engines already dump Jelly). `ret:Horizon`
  says how much and where, and a reaction can load it back, read-only, into the inspector.
- **Compact.** A snapshot plus a tail. Persistence already does this (a base and up to 64 chunks).
  For undo it means a checkpoint: "undo stops here", and the state is untouched.
- **Notify.** Notice is constant-cost, never per item:
  - `ret:Horizon` is graph state, and components read it. The change log view says "older than 14:02
    not kept · 1,240 archived · Download". A disabled Undo says where undo history starts.
  - An `ann:` announcement fires only when a person-facing horizon is crossed for the first time in a
    session.
- **Ask.** A `ret:Pressure` event is addressed to the retained thing, when a budget is reached and the
  policy says `ret:Ask`. A reaction answers it by stating a decision (archive, drop, keep, extend), as
  reactions answer anything. The host can answer through a mount callback, `onRetention(pressure)`,
  beside `onRefused`. A person-facing prompt is a component that reads open pressures. If nobody
  answers within the turn, `ret:otherwise` applies.

**Data never gets `ret:Drop`.** The vocabulary refuses it: a SHACL shape on `per:Policy`, file
stores and owned graphs. Under pressure (a quota, a budget), owned data takes these steps:

1. The write path never deletes the old copy before the new one is written (write, then swap).
2. A failed write is a `ret:Pressure` on the policy, and the state is marked unsaved
   (`per:unsaved true`), which a component can show: "Not saved on this device".
3. The person is offered a way out: export, delete things themselves, or ask the browser for
   persistent storage (`navigator.storage.persist()`).
4. Nothing is removed on their behalf.

### 5.3 Derived state: a budget, not a policy question

Derived state is evicted, not asked about:

- **Renderings of hidden cases and pages.** A `ret:Budget` on a projection (say, `ret:maxTriples`, or a
  number of parked roots) evicts the least recently shown parked roots in idle time.
  - Eviction drops their pairs' outputs, provenance and set-aside elements, and leaves them deferred,
    as if never shown. Showing one again costs its first render.
  - Never evicted: what is shown, what is `sem:warm sem:Eager`, and cases with `c:keptHidden`.
  - Islands are torn down with their case, and document-only state (scroll, media position) goes
    with it. That is a visible cost, so islands can opt out.
- **Engine memory.** Wasm memory cannot shrink, so the only lever is re-instantiation.
  - In idle time, when live state is well below the high-water mark (say under half), the store
    dumps Jelly, starts a fresh instance, loads it and swaps. That is the hybrid store's idle rebuild,
    for the engines.
  - It is engine work (#9).
  - It is O(store) and rare, never on an interaction.
- **Host caches.** Each long-lived cache gets either a cap or an owner it dies with:
  - `names`, `ownWarmth`, the exact-dependency cache, `consumers`, the host term caches, `clipboardTexts`;
  - and the N3 dictionary, through a rebuild like Oxigraph's.
  - These are host-internal, so they need no vocabulary. Their sizes go into `footprint()`, so the
    soak test sees them.
- **The server's warm runtime.** It needs `maintain` between requests, and a recycle after N requests
  or M distinct terms.

### 5.4 Defaults per class

| class | default policy | on expiry | visible to the person | configurable per app |
|---|---|---|---|---|
| Data | none (kept) | - (refused) | quota pressure: unsaved marker, announcement, a prompt | quotas and caps as SHACL (`file:` already does this) |
| Undo | its own history per document (§6, question 1), `ret:Latest 500` steps | compact (a checkpoint) | Undo disabled, with where history starts | the amount, and whether it is remembered |
| Change log | `ret:Latest 200` | drop; archive when the app says so | the log view's horizon line; download | amount, duration, archive target |
| Inspection logs (`net:`, state, sync, stall) | as today | drop | horizon line in their views | amount |
| Announcements | those that matter `ret:UntilAcknowledged` (`ann:retention`), others the region's `c:limit` | drop | those that matter stay until dismissed | which reactions' announcements wait (`ann:retention`) |
| Derived renderings | `ret:Budget` per projection | evict | none; a slower first show | the budget; `sem:warm` and `c:keptHidden` exempt |
| Engine and caches | high-water rule, caps | rebuild, evict | none | none (host) |

### 5.5 Testing

- **Soak, wider.**
  - The footprint gains the engine's term count, wasm bytes, the host caches above and the N3 or hybrid
    dictionary.
  - A **site soak** shows every page twice and asserts derived triples within the budget, and wasm
    memory back under a bound after compaction.
  - A soak runs on N3 and hybrid too.
- **Conservation: nothing owned is lost.**
  - A session makes owned data, persists it and runs far past every bound.
  - After a reload, every owned resource is in the store and in storage.
  - For each stream: appended = kept + archived + dropped, where `ret:Horizon` gives the last two.
- **Pressure.**
  - A backend that throws `QuotaExceededError` leaves the earlier copy intact, raises `ret:Pressure`
    and shows the unsaved marker.
  - Kept files survive a page whose files graphs arrive late.
- **Cost.**
  - Retirement costs what expires.
  - A horizon update is O(1) per tick.
  - Eviction and compaction run only in idle time. `test/cost.test.ts` counters stay equal with a
    budget that has evicted.
- **Parity.** `ret:` rules (horizon lines, pressure prompts) have SPARQL and function twins, like any
  rendering.

### 5.6 Prior art

- **Browsers' storage** distinguishes best-effort from persistent: under pressure a best-effort
  origin is evicted whole, least recently used first, and `navigator.storage.persist()` asks to be
  exempt. Owned data should ask for persistence and surface `QuotaExceededError` instead of
  swallowing it.
- **LDES retention policies** describe on the view what a client can rely on being kept. The policy
  is published data, so a reader knows what is missing. Semblance already follows this for its streams.
- **Event sourcing** keeps state as snapshots plus a tail, and moves old events to cold storage
  rather than deleting them. That is the archive and compact exits.
- **Editors' undo** is per document and limited by count (Vim's `undolevels`, VS Code's per-model
  stack). Some keep it across sessions (Vim's `undofile`). Undo should be scoped to what it edits,
  not to the whole app.
- **Git's gc and reflog expiry** prune only what is unreachable, after a grace period: 90 days for
  reflog entries, 30 for unreachable ones, and two weeks for loose objects. Reachable means owned and
  is never pruned. Expiry is for history, with time to change one's mind.

## 6. Decisions

Agreed on 2026-11-16. Where a decision changes §5, it wins.

| question | decided |
|---|---|
| Vocabulary | A `ret:` layer. Retention policies are the main mechanism, and the app states them. |
| Asking | **Callbacks are the last line of defence.** Policies decide first, then reactions to `ret:Pressure`. Only what neither settles reaches the host's `onRetention`, and what history must be asked about is asked that way. |
| Undo | It stays on the change log, with a **bigger bound**. A second policy keeps the members that recorded an undoable change longer than the rest (§6.1). |
| Memory | The app can set a **maximum memory** (`ret:MemoryBudget`, `ret:maxBytes`). The runtime measures what it can: the engines' wasm memory everywhere, and the JS heap where the browser reports it (Chromium's `performance.memory`, and `performance.measureUserAgentSpecificMemory()` when cross-origin isolated). |
| Derived budget | The renderings' budget is part of that memory budget. **Both projections, screen and text, share it.** |
| Offload | **What leaves memory can go to browser storage** (IndexedDB) and comes back **live**, into the graph, when something reaches for it. That covers history past a horizon, undo past it, and cold graphs. Dropping is for what is rebuildable. |
| Archives | They load back into the live graph, not just into a viewer. |
| Stale storage | Keys of policies no longer declared are **swept**, once every graph the app declares has loaded. |
| Horizons | Crossing a person-facing horizon **is announced** (`ann:`), once per crossing, not per item. |
| Server | The warm runtime runs maintenance between requests **and** is recycled after a number of requests or distinct terms. |
| Tooling | A **Memory tool** beside the inspector. It shows usage by class and graph, budgets, horizons and offloaded stores. It **controls pressure**: you can simulate a level, evict now, offload now and set the maximum. Tests drive pressure the same way. |

### 6.1 Undo on the log, with a bigger bound

The change log keeps two policies, and a member is kept while either keeps it (LDES semantics):

```turtle
beh:ChangeLogView ldes:retentionPolicy beh:ChangeLogRetention , beh:UndoRetention .
beh:ChangeLogRetention a beh:LatestMembersPolicy ; ldes:amount 200 .
# Members that recorded an undoable change (beh:asserted / beh:retracted) are kept longer.
beh:UndoRetention a ret:Latest ; ldes:amount 1000 ; ret:members beh:UndoableMemberShape ;
    ret:onExpiry ret:Offload .
```

`ret:members` narrows a policy to the members that conform to a shape. As built, `ret:having` does it
(`ret:having beh:asserted , beh:retracted`, §8.3), and `ret:members` was not added (§5.1). The views that
aggregate the log keep their constant cost, because a retirement is a −1 delta whichever policy let the member go.
Undo past 1,000 steps loads the offloaded members back, live, so in practice undo is bounded by
storage, not memory. When storage refuses, the horizon is announced and a disabled Undo says where
history starts.

### 6.2 Offload, and loading back

`ret:Offload` is an exit (`ret:onExpiry`). It does three things:

1. **Writes before it removes.** What leaves goes to an IndexedDB store of the app (a `per:Database`
   scope) as Jelly frames, keyed by the retained thing and a range (sequence numbers for a stream,
   a graph name for a cold graph). Until that write succeeds, what left waits in memory
   (`ret:pending`). A refused write is `ret:Pressure` (§6.3), never a silent drop.
2. **Records what it offloaded.** `ret:Horizon` gains `ret:offloaded` (a count) and the ranges
   held. Views read them, so a log view can say "1,240 older events in this browser · Show".
3. **Loads back on demand.** A `ret:Recall` request names a range, written by a reaction (Show,
   Undo past the horizon, a navigation to a cold graph's page) or by the host. The effect reads the
   frames and applies them as an ordinary input delta. The recalled members are subject to the same
   policies, so recalling does not unbound memory: something colder is offloaded to make room.

As built (`src/retention/chunk.ts`), a stored chunk is one Jelly stream of triples, written by the
TypeScript codec (`src/jelly/`), so every store writes and reads it alike, N3 and Oxigraph included.
It holds up to 64 members' closures in order, and the members themselves (IRI, sequence number,
time) in its last frame's metadata (`semblance:members`: each IRI as what it shares with the one
before plus the rest, sequence and time as differences). Its lookups name each IRI prefix, name and
datatype once, so a change-log chunk of 64 members (1,215 triples) takes 14,307 bytes where it took
167,864 as JSON with N-Triples, about a twelfth (`test/retention-jelly.test.ts`). IndexedDB holds
it as bytes (`Backend.setBytes`); a storage of strings only (web storage) gets base64, a third
more. Blank nodes keep their labels on the way back: an offloaded member is a minted IRI, but what
it recorded (an undo's `rdf:Statement`, whose object is any term of the app's graph) can be a blank
node, and a reader that scoped labels to the chunk (as an engine's `loadJelly` does) would bring
back a different node, which the undo would then not find.

A stored value says what it is, so no format marker is added: bytes, or text that is not JSON, are
a Jelly stream (whose stream options carry the Jelly version); text that starts with `{` is a chunk
of the earlier layout (`{ members, nt }`, the closures as N-Triples), which is still read. Chunks
never outlive their run (a new page sweeps the keys of runs whose pages have closed, §8.11), so the two only meet in a
storage an earlier version wrote to. A chunk that cannot be read is counted as dropped, as one the
storage lost is.

Cold graphs are the same mechanism, applied to graphs instead of stream members. A graph not shown
for a while, under pressure, is offloaded (owned graphs) or unloaded (graphs the app can fetch
again: its own Turtle) and comes back when a page that needs it is shown.

### 6.3 Memory budget and pressure

`ret:MemoryBudget` on the app (or a `mount` option, for the host) sets `ret:maxBytes`. A pressure
effect samples what it can measure in idle time, at most once a second:

- the engines' wasm memory;
- the JS heap, where reported;
- an estimate from triple counts per graph where nothing else is reported.

It writes a level (`ret:Normal`, `ret:Elevated`, `ret:Critical`) and the figures into
`urn:semblance:retention`. Each level is answered in a fixed order, cheapest and safest first:

1. evict derived state, least recently shown first (both projections; never what is shown,
   `sem:warm sem:Eager` or `c:keptHidden`);
2. compact the engines when live state is well below their high-water mark;
3. offload history and cold graphs to browser storage;
4. raise `ret:Pressure` on what is still over, for reactions to answer;
5. call `onRetention`, and announce what it decided.

Owned data is never dropped at any step. It can only be offloaded, and it is marked unsaved when it
cannot be.

### 6.4 The earlier recommendation, in order of risk

The phases below are in order of risk, and the first does not wait on the design.

1. **Fix the losses and leaks now, as ordinary bugs.**
   - Make the persistence write a write-then-swap, and handle quota errors.
   - Make kept-file restore wait for the graphs that name the files (after a test confirms the loss).
   - Read the state and sync logs' bounds from the graph.
   - Remove a dismissed toast's `c:open false` with the toast.
   - Fix network capture's in-flight orphans.
   - Fix the uncapped host caches and `HtmlIndex.consumers`.
   - Clean dangling references at retirement.
   - Fix the change log's persisted undo statements (the parity break).
2. **Retention vocabulary and horizons.**
   - Add `ret:` with `ret:Horizon` and one retirement effect for every stream.
   - Add the horizon lines in the log views.
   - Move undo off the change log into a history per document (or per `beh:log`), with its own policy
     and a visible horizon.
   - Move `c:diff` onto a baseline the editor owns.
3. **A budget for derived state.**
   - Evict least recently shown parked renderings.
   - Add engine compaction by re-instantiation, with the engine session.
   - Add the site soak.
4. **Archive and ask.**
   - Add archive targets (`per:` and Jelly download first, remote later).
   - Add `ret:Pressure`, `onRetention` and a prompt component.
   - Handle owned-data pressure end to end.

### 6.5 Graphs a page needs

A page rendered beforehand names the graphs its first render read (`src/server/page-graphs.ts`
`neededGraphs`, checked against the page rendered with every graph), and its client loads those
and, after the first page, no more until something shown needs them (`src/web/page-graphs.ts`,
`PageGraphs`, #553). On the site a page names about 48 to 53 thousand of the 109 thousand triples
its files hold: the component styles (26 thousand) are read only by the stylesheet's compiler,
which the build runs, and most pages show a few of the gallery's and examples' files. Before every
patch, what the page shown needs and has not got is taken in, so it is never shown with less than a
client with every graph shows:

- **Another page:** the graphs the build's index (`semblance-graphs.json`) names for its address;
  for a page rendered in place after another (`nav:rendersInPlace`: a term of the Reference after
  `/reference/`), that page's; or every graph for an address it does not name (a page whose check
  failed).
- **What a view is bound to** (`c:bindFrom`, `c:bindProperty`: the term the Reference shows): the
  index's graphs of that value and of its classes (`boundGraphs`). The build names them on a page
  rendered in place, with the graphs of the page it follows (#714).
- **A node placed** that the loaded graphs do not describe (a page's content, a translation), or an
  instance of a class they do not state (a dialog opened, a tab chosen, the tools window): what the
  index says it needs (`placedGraphs`: a class's own graphs, its superclasses' and the framework's
  graphs that name it; a node's own graphs).
- **What reads more than it shows** declares it: `ret:needs` on a node, or on a class for each of its
  instances, while it is shown. `ret:needs ret:AllGraphs` reads across the whole app: the command
  palette (`c:CommandPalette`) lists every command, shortcut and place. A page that reads across
  the whole app needs none: the build names the graphs its queries and open patterns read (the Data
  page's table of every class, docs/SSR.md, #721).
- **What declares stored state** (a `per:Policy`, a `nav:Dimension` carried by a `per:` scope, a
  kept file) comes after the first page in any case, in idle time a slice at a time, so what it
  declares is restored and nothing is swept that it declares (§8.11). The index lists those graphs.

The texts of every graph are fetched in idle time after the first page, so taking a graph in costs
a parse and the change, not a fetch. What is loaded stays loaded: unloading was tried as cold graphs
(#545) and gave about 1 MiB back.

**Graphs ahead of need.** Taking graphs in costs the change, and it is paid in the change that shows
them: on the site, a first click on the Reference took its 137 graphs in (72 thousand triples, 1.2 s),
however long the visitor had waited. `ret:loadAhead` on the memory budget says how far ahead of need
graphs come instead (#712):

- **`ret:WhenNeeded`** (the default): as above, the least memory.
- **`ret:Near`**: before anticipation (`sem:anticipates`, `sem:anticipatesNear`) prepares an option,
  it takes in what that option would need (`PageGraphs.ahead`: the index's graphs for the address the
  choice would have, `Navigation.pathWith`, what its content needs, every graph for content that
  declares `ret:needs ret:AllGraphs`), in idle time.
- **`ret:Eager`**: as Near, and every other graph besides, in idle time once the first page is quiet:
  the likeliest first (those more pages of the index name, `PageGraphs.likeliest`), a batch of about
  16,000 triples at a time, with what anticipation asks for between batches. Above Normal pressure it
  stops between batches, and goes on once pressure is Normal again (#713).

`PageGraphs.takeAhead` takes them in as several changes (src/slices.ts `arrive`), reading as many
graphs per idle period as fit; what the page shown needs of them meanwhile goes in at once. The site
is Eager. A click-through of its sections and pages (`scripts/journey.ts --journey`, Chrome, a
production build) went from 3,650 ms in all to 2,059 (median click 167 → 50 ms, the Reference 676 →
60), for about 40 MB more after load (84 → 126 MB of heap and WebAssembly memory, after a collection);
every graph is in about 2.6 s after the first page. Pointing (on intent) halves a small page's click
with 150 ms of hover but cannot cover the Reference's, and added nothing to Near or Eager; parsing in
a worker would save at most the parse, about 5%. On a slow device (4× CPU) every graph took about
10 s, and anticipation waited for all of them: a first click on Docs 3 and 8 s after load took
1,593 and 1,955 ms, against 722 and 735 as Near. Batches, with anticipation between them, made it
894 and 944, and the six first clicks measured 3,662 ms in all, against 5,264 before and 4,001 as
Near; at full speed the same clicks are within about 5% of before (#713).

## 7. Plan, and what is built

Tracked in #530, linked from the Plan (#8).

| piece | where | state |
|---|---|---|
| Retention policies for every stream, offload to IndexedDB, recall, horizons, announcements | `ontology/layers/retention.ttl`, `src/retention/` | built |
| Offloaded history as Jelly frames (§6.2), bytes in IndexedDB, base64 in web storage | `src/retention/chunk.ts` | built |
| Undo on the change log, bigger bound, recalled past it | `beh:UndoRetention`, `src/behaviour/events.ts` | built |
| The memory budget, pressure, eviction of hidden renderings, `onRetention` | `src/retention/pressure.ts`, `Engine.evict`, `Runtime.evict` | built |
| The Memory tool, with usage by graph, class and host structure, the engines' live estimate and Compact now | the site's Tools window (`demo/app.ttl`, `ui:memoryTab`) | built |
| The losses and leaks of §3 (remembered state on a full storage, kept files, toasts, network capture, host caches, the server's warm runtime), and network capture on the shared module | #537 | built |
| Engine compaction: giving wasm memory back, in idle time a slice at a time (changes made meanwhile journaled and replayed) | `rdf-engine/host/store.ts` (`compact`, `compactStep`), the engine (#9) | built; the pressure effect compacts when it would win, which finishes a compaction in flight at once, and `ret:CompactNow` asks for it |
| Soaks: the footprint with terms, wasm bytes and host caches; the site within a budget; N3 and hybrid | `test/soak*.test.ts` | built |
| N3's dictionary copied once it outgrows what is stored (the N3 store and the hybrid's mirror) | `src/store/n3.ts`, `src/store/hybrid.ts` | built |
| Toasts that wait for acknowledgement (`ret:UntilAcknowledged`, `ann:retention`) | `ontology/layers/announce.ttl`, `src/retention/policy.ts`, `src/layers/announce.ts` | built |
| A disabled Undo says where history starts (`beh:UndoHorizon`, `beh:UndoableCounts`) | `ontology/layers/behaviour.ttl`, `src/behaviour/undo.ts` | built |
| Remembered state by `ret:Within`: `per:retention` measured from each stored triple's age, set aside (or dropped where the policy says so), on a horizon, announced, recalled | `src/persistence.ts`, `ontology/layers/persistence.ttl`; §8.9 | built |
| Nothing owned lost across a reload: settings, the site's look, a kept file and the remembered change log, under critical pressure and a refusing storage, with each run's streams conserved | `test/reload-owned.test.ts` | built |
| Stale storage keys swept once every declared graph has loaded: remembered state no policy declares, kept files no graph names, what closed pages offloaded; never what another open page may use (§8.11) | `Runtime.graphsLoaded`, `holdGraphs`, `src/pages.ts`, `Persistence.sweep`, `Retention.sweep`, `src/files.ts` `restoreKept`; `test/sweep.test.ts` | built |
| References to a retired member leave with it, in every graph; those of its stream's graph are stored with an offloaded member and come back with a recall | `ret:Reference` (`ontology/layers/retention.ttl`), `RetainedStream.leave` and `recall` (`src/retention/offload.ts`); §8.10 | built |
| `ret:pinned`: a member a person keeps, never let go by a policy or by pressure until unpinned | `ontology/layers/retention.ttl`, `src/retention/policy.ts` | built |
| LDES's own policies as LDES defines them: `ldes:DurationAgoPolicy` a `ret:Within`, `ldes:PointInTimePolicy` from a point in time, `ldes:LatestVersionSubset` the newest versions of each entity (before, its `ldes:amount` was read as the stream's newest members) | `ontology/layers/retention.ttl`, `src/retention/policy.ts` | built |
| `ret:Budget`, `ret:members`, `ret:Compact`, `ret:Ask` | §5.1 | decided: not added, each expressed by what is built |
| Remote writes the store has not answered survive a reload: stored before they are sent, sent first by the next page, applied once (the store recognises a write's id); memory holds the latest `src:PendingWrites` keeps, storage the rest; a refused storage counted (`src:unsaved`) | `src/remote.ts`, `src/node/source-server.ts`, `test/remote.test.ts`; [REMOTE.md](REMOTE.md#writes-that-wait) | built |
| Cold graphs offloaded or unloaded under pressure | #545 (closed, its notes kept) | decided: not built; about 1 MiB on the site, against a hook on every change |
| Graphs loaded when a page needs them: the build's index by page and by node placed, `ret:needs` for what reads the whole app, the graphs that declare stored state after the first page (§6.5) | `src/web/page-graphs.ts`, `src/server/page-graphs.ts`, `ret:needs`; `test/page-graphs.test.ts` | built |
| Owned data out of memory: a collection's fragments leave and come back by need, readers never see part as all | §9, `src/retention/fragments.ts`, `src/retention/readers.ts`; `test/fragments*.test.ts`, the Archive example | built; two tabs, migrations of stored fragments, their sweep, `ret:needs` and a location naming a member are #685 |
| Remembered state that could not be saved announced and waiting | | not yet |

## 8. Using retention

### 8.1 Declaring a policy

A stream says what it keeps through its view's policies, as in LDES. A member is kept while any
policy keeps it:

```turtle
ex:Orders a ldes:EventStream ; tree:view ex:OrdersView .
ex:OrdersView ldes:retentionPolicy ex:KeepRecent .
ex:KeepRecent a ret:Latest ;          # or beh:LatestMembersPolicy, its subclass
    ldes:amount 500 ;                 # the 500 most recent
    ret:onExpiry ret:Offload ;        # what leaves goes to this browser's storage (default ret:Drop)
    ret:storageAmount 20000 ;         # and storage keeps 20,000 of them, then drops the oldest
    ret:announce true .               # a person-facing history: the first offload or drop is announced
```

- **`ret:Within`** (or `ldes:DurationAgoPolicy`) keeps by age: `tree:value "PT10M"`.
- **`ret:having`** narrows a policy to members with one of the given properties. It extends the
  others: a member they let go is offered to it.
- **`ldes:PointInTimePolicy`** keeps what was appended from its `ldes:pointInTime` (an `xsd:dateTime`) on.
- **`ldes:LatestVersionSubset`** keeps the `ldes:amount` (default 1) newest members of each entity: the
  stream's `ldes:versionOfPath` names, on a member, the entity it is a version of (without one, each
  member is its own). It is a policy of its own, not a `ret:Latest`, whose amount counts the stream's
  members. A member's entity is read at the next append, once the write that appended it has put its
  triples in the graph; what only this policy keeps is set aside out of the others' way, so a member
  costs what it retires.
- **`ret:pinned true`** on a member (a reaction writes it, in the input graph) keeps it whatever the
  policies say, and memory pressure does not take it either. It counts as in memory on the horizon.
  Once the statement goes, the member leaves at the next append, by the exit of the policy that let it
  go. Each append looks at each pinned member once, so pins are for what a person keeps, not for a
  policy's work. A pinned change that is undoable keeps its member, not the history around it: once
  the steps between it and what memory holds were dropped, an Undo that reaches it undoes it if it
  still applies.
- **`ret:recallLimit`** on the stream bounds how many recalled members memory holds besides what the
  policies keep (default 1,000).
- **No policy** means the stream keeps everything, as LDES says. Every stream Semblance itself writes
  declares one.

Change a policy in the graph and the next append follows it. An app's own stream is retained by the
same code. From a host effect:

```ts
import { logStream } from '@semblance-dev/semblance'

const log = logStream(runtime.retention, EX + 'Orders', 'urn:example:orders', (d) => runtime.write('urn:example:orders', d))
const leaving = log.append({ iri: member.value, seq, at: Date.now() })   // what no policy keeps any more
runtime.write('urn:example:orders', { add: memberTriples, remove: leaving })
```

A stream whose members own more than their own triples (the change log's recorded changes, minted
under the member) gives `runtime.retention.stream(iri, host)` a `closure`, as `src/behaviour/events.ts`
does.

### 8.2 Offloading and recalling

What leaves by `ret:Offload` goes through three stages:

1. Its triples are taken as it leaves the graph, in the same write.
2. It is written to storage in chunks of 64 members, each one Jelly stream (§6.2), off the
   interaction.
3. Until a write succeeds, it waits in memory, its triples as they left (`ret:pending`), so a
   refused write loses nothing.

The storage is `mount`'s `retention.storage`. By default it is this browser's IndexedDB (database
`semblance-offload`); `false` turns offloading off, and then `ret:Offload` drops and counts. Any
`Backend` serves: one with `getBytes`/`setBytes` holds the chunks as bytes, any other as base64
text. Keys start with `semblance:ret:<run>|`. A new page sweeps what pages that have closed
offloaded, because history goes with the page that kept it; a page still open (another tab) keeps
its own (§8.11).

To bring history back into the live graph:

- **From a reaction:** `?stream ret:recall 50`. The effect performs the recall, then removes the
  request.
- **From the host:** `runtime.retention.get(stream).recall(50)`.
- **From the person:** `c:HorizonList`'s Show older button.

Recalled members are members again. Views over the stream see them, and memory holds them up to
`ret:recallLimit`. Recalls of a stream run one at a time, in order: Undo pressed again before the
last recall came back waits for it, rather than bringing the same chunks back twice. Storage keeps
its chunks in the stream's order, whenever each was written, so a recall takes the most recent and
`ret:storageAmount` drops the oldest, also of what memory pressure sent back later.

### 8.3 Undo

Undo stays where it was, on the change log's members (`beh:asserted`, `beh:retracted`), with a
bigger bound. `beh:UndoRetention` keeps the 1,000 most recent members that recorded an undoable
change, besides the log's 200 newest, and offloads past that. Raise or lower its `ldes:amount` per app.

- **Recall ahead of need.** An undo that reaches one of the 16 oldest undoable members in memory
  recalls the most recent offloaded ones (64 at a time). The next undo finds them, so undo goes
  back as far as storage holds.
- **No gaps.** What memory holds of undo history stays one contiguous run. When something must leave
  it, an undone member goes first (losing only its redo), otherwise the oldest. An undo never skips
  a step.
- **No repeats.** An undone member is stored without its recorded change, so a recall never offers
  to undo it twice.
- **Where history starts.** With nothing in memory to undo, a `beh:Undoer` is disabled and says why,
  as its tooltip and its accessible description: "Nothing to undo", or, once the log's horizon has
  dropped members, "History starts here: 1,240 older changes were not kept" (`beh:HistoryStarts`,
  in the viewer's language and number format). What it counts is `beh:undoableCount` on the log, a
  maintained view (`beh:UndoableCounts`) of the members in memory with a recorded change not undone,
  so a step costs what it changes. Storage needs no count of its own: Undo recalls ahead of need, so
  what storage holds is back in memory before the last step there is undone.

### 8.4 Horizons and announcements

Each retained stream has a `ret:Horizon` at `<stream>/~horizon`, in `urn:semblance:retention`. It
carries:

- `ret:inMemory`, `ret:offloaded`, `ret:pending`, `ret:recalled` and `ret:dropped`;
- `ret:oldestKept`;
- `ret:refused` (why storage last refused).

It is written only when a figure changes. Rules read it like any graph state. `c:HorizonList`
(Data group) lists every horizon, or the one `c:of` names, with Show older (`c:limit` members at a
time, 50 by default). The site's Change log tool shows the log's.

The first time in a session that a person-facing policy (`ret:announce true`) offloads or drops,
the effect raises one event on the stream: `ret:Offloaded` or `ret:Dropped`. Its reaction
announces it ("Older history moved to this browser's storage", "Older history is no longer kept"),
in the viewer's language, as a toast.

An announcement that matters waits for a person. Its reaction names a `ret:UntilAcknowledged` policy
(`ann:retention`); the change log's view carries one, `beh:AnnouncementRetention`, and
`ret:AnnounceDropped` and `ret:AnnouncePressure` name it:

- **No limit pushes it out.** The region's `c:limit` counts only the other toasts; every waiting one
  not yet acknowledged is shown besides them, oldest first.
- **No bound retires it.** The log holds its event back, whatever its age or number, while it waits.
- **Dismissing it acknowledges it.** The ✕ states `ret:acknowledged true` on the event
  (`ann:Acknowledge`); the log then lets the event go as it would have, and the statement goes with
  it (into storage, when it is offloaded, so a recall does not show the toast again).

Toasts have no timeout: the others leave as newer ones arrive or the log retires their events.

```turtle
ex:SyncFailed a beh:Reaction ; beh:when ex:Failed ;
    ann:announces "Your changes could not be sent"@en ; ann:tone sty:Danger ;
    ann:retention beh:AnnouncementRetention .   # stays until dismissed
```

### 8.5 The memory budget

```turtle
ex:memory a ret:MemoryBudget ; ret:maxMiB 512 .       # or ret:maxBytes, or ret:maxFrom a slider
ex:memory ret:keepDerived 300000 .                     # derived triples kept, at every level
```

`mount(element, { maxMemory: 512 * 2 ** 20 })` declares one for a graph that has none. The pressure
effect (`src/retention/pressure.ts`, attached by `mount`) measures in idle time, every two seconds:

- the engines' WebAssembly memory;
- the JS heap, where the browser reports it (Chromium's `performance.memory`). Up to Chromium 143 its
  figure held the engines' memory too (151 and later leave it out), so each is counted once:
  `ret:heapMiB` is the JS part alone and `ret:usedMiB` the sum;
- otherwise (WebKit, Firefox, Node), an estimate from the store's triples: 300 bytes of JS a triple,
  derived or loaded, as measured on the site (`HEAP_ESTIMATE`, #548; 600 a derived triple before #554
  and #679 cut the bookkeeping).

The level is judged on what is retained: the engines' memory, and of the JS heap its lowest figure
of the last 20 seconds. Between V8's major collections the heap figure also holds garbage, several
times what is retained (on the site's examples, Chrome 157: ~150 MB retained, ~690 MB just before a
collection), and pressure must not evict for garbage that is about to go (#553).

It writes `ret:level` (`ret:Normal`, `ret:Elevated` from `ret:elevatedAt`, default 0.8, `ret:Critical`
from 1) and the figures (`ret:usedMiB`, `ret:heapMiB`, `ret:wasmMiB`, `ret:liveMiB`,
`ret:compactedMiB`, `ret:triples`, `ret:derivedTriples`, `ret:evicted`) into
`urn:semblance:retention`. `ret:liveMiB` is the store's estimate of what its live state needs
(`liveBytes`): against `ret:wasmMiB`, it says what a compaction would give back. Each level is answered in this
order:

0. **Keep derived state within its own budget,** at every level: `ret:keepDerived` on the budget, a
   number of derived triples. Past it, what is hidden and was shown or prepared longest ago loses its
   renderings, down to nine tenths of it, so a long visit keeps the last pages ready rather than every
   page it ever showed. The site keeps 300k (a few pages beyond what its first page prepares): after a
   walk of every example it holds ~250k derived triples instead of 637k, and a revisit of a page it let
   go renders it again (~100–150 ms instead of ~50).
1. **Evict derived state.** What is hidden loses its renderings in both projections, screen and
   text: a quarter of them at Elevated, all at Critical (`Runtime.evict`, `Engine.evict`). Never
   evicted: what is shown, what is `sem:warm sem:Eager`, and what is always evaluated. Evicted work
   is parked as if never shown, and a page shown again renders exactly as on a fresh visit. While
   pressure is above Normal, idle time evaluates nothing hidden ahead of time.
2. **Compact the engines,** when the store can and it would win: when the live estimate is below
   three quarters of the memory at Elevated, nine tenths at Critical. At Elevated a step starts or
   continues one a slice at a time (`store.compactStep`, 8 ms), which idle time carries on; at
   Critical it finishes now (`store.compact({ below })`). At Normal the store compacts on its own
   in idle time (below 0.7, once it has been quiet for 3 s: `rdf-engine/README.md`). Either way the
   effect carries a compaction in flight on in idle callbacks until it swaps, also once the page's
   idle warming has stopped, so a copy takes one quiet moment rather than a slice per measurement
   (which held both instances for a minute and more, #555). The instance it drops is freed when V8
   next collects, some seconds later (7–8 s in most runs on a quiet page); Measure usage lists it
   (`store.dropped`, `store.droppedBytes`).
3. **Offload history.** What was recalled goes back to storage, and at Critical so does the oldest
   half of what `ret:having` policies hold.
4. **Raise `ret:Pressure`** on the budget, for the app's reactions to answer: raise the budget, close
   what the app can close. Its framework reaction announces it. This happens once per crossing into
   Critical, after the effect's own steps have run twice.
5. **Ask the host** (`onRetention`) once per crossing, after a third step.

`ret:simulate` on the budget (`ret:Normal`, `ret:Elevated`, `ret:Critical`, or `ret:Measured`, the
default) makes the effect act as if a level held. `ret:request` asks for one step once, now:
`ret:Evict`, `ret:OffloadNow`, `ret:CompactNow` (whatever it would win), or `ret:Measure`.

**Usage** is measured only when `ret:Measure` asks, since it counts everything. The store's own
SPARQL does the counting, so nothing is copied out of it. Each measurement replaces the last with
`ret:Usage` nodes minted under the budget:

- `ret:GraphUsage`: the triples of each graph (`ret:graph`, `ret:DefaultGraph` for the default one);
- `ret:ClassUsage`: the classes with the most instances, in every graph (`ret:class`, `ret:name` its
  prefixed name, `ret:instances`; `ret:usageLimit` of them, default 25);
- `ret:StructureUsage`: the entries of each host structure by name (`screen.engine.refs`,
  `text.index.nodes`, `views.refs`, and the runtime's and store's where they report a `footprint()`),
  and `ret:bytes` where the footprint estimates them (`<name>Bytes`: the engine's refs, outputs,
  links, readers, types and parked work; the index's nodes, attribute nodes, kept order and
  precedence edges). The estimate counts the containers as V8 lays them out with pointer compression,
  not the strings they point to (`src/small.ts`); on the walk of the examples it is within 1% of what
  V8 measures (#554).

`ret:measuredAt` says when. An app's own view reads them like any other triples.

Measured on the site: a visit of every page holds 1,107k triples. Evicting at Critical leaves 180k
(147k at start), and every page shown again is byte-identical to a fresh render
(`test/retention-evict.test.ts`).

### 8.6 The last line of defence: `onRetention`

```ts
mount(element, {
  root, graphs,
  maxMemory: 512 * 2 ** 20,
  onRetention: async (r) => {
    if (r.reason === 'memory') return { maxBytes: r.maxBytes * 1.5 }   // or nothing: keep what is
    if (r.reason === 'storage') return { drop: !(await askThePerson(r.stream!)) }
  },
})
```

It is called only when policies and reactions have not settled it:

- **`reason: 'memory'`.** The budget stayed exceeded after every step. Answer with a new `maxBytes`,
  which is written to the graph, or with nothing.
- **`reason: 'storage'`.** The browser keeps refusing to store a stream's offloaded history, and more
  than twice what its policies keep waits in memory (`stream`, `pending`). Answer `drop: false` to
  keep it there. Without that answer, the oldest of what waits beyond the bound is dropped, counted
  on the horizon and announced.

Nothing here ever drops owned data. The default graph, remembered state and kept files are not
retained streams. Remembered state expires only by its own policy's `per:retention` (§8.9).
Remote writes the store has not answered are not retained streams either: their policy
(`src:PendingWrites`) bounds only what memory holds of them, and the rest wait in storage until the
store answers ([REMOTE.md](REMOTE.md#writes-that-wait)). One storage refuses stays in memory,
counted by `src:unsaved`.

### 8.7 The Memory tool

The site's Tools window (⌘.) has a **Memory** tab, which is a view of the same graph. It shows:

- the level and the figures (`c:Metrics` of `ui:memoryBudget`);
- the maximum, a slider the budget follows (`ret:maxFrom`);
- a choice that simulates a level;
- Evict hidden views, Offload history, Compact engine memory and Measure usage, which are
  `c:Setter`s writing `ret:request`;
- every stream's horizon, with Show older;
- what the last measurement found: tables by graph, by class and by host structure, the last with
  the estimated bytes of each, largest first (`c:Table`s over the `ret:Usage` nodes).
- remembered state the browser refused to store (`per:unsaved`), which stays the earlier copy until
  a later write succeeds.

Simulate Critical on a long visit to watch the derived triples fall and the announcement arrive.
After it, Engine memory against Engine live state shows what Compact engine memory would give back,
and Measure usage shows where what is left is.

### 8.8 Testing an app under pressure

- **Inject the measurement.** `new MemoryPressure(runtime, { sample: () => ({ wasmBytes, heapBytes }) })`,
  then `await pressure.step()`. Each step measures and acts once.
- **Simulate in the graph.** `ret:simulate ret:Critical` works in tests as in the tool.
- **Give storage you can fill.** `runtime.retention.use(backend)` takes any `Backend` with `keys`. Set
  `runtime.retention.opts.schedule` to run writes at once, and `await runtime.retention.flush()`.
- **Assert conservation.** For every stream: appended = `inMemory + offloaded + pending + dropped`
  (`RetainedStream.figures()`), and `dropped` stays 0 where the app promises it.
- **Bound the soak.** A soak test that measures "once the log is at its bound" must pass every bound,
  `beh:UndoRetention`'s too; `test/soak.test.ts` sets it smaller to do so.
- **Sample live state, not garbage.** Term dictionaries are collected only once they have grown by
  half (the engines in idle time, N3 by a copy), so a sample between collections sees garbage rising,
  not growth. Call `store.compact()` before each sample: the terms are then the live ones.
- **WebAssembly memory is a high-water mark.** It never shrinks without a compaction. Assert that it
  stops growing (the same figure over the second half of a soak), not that it is flat.
- **Soak within a budget.** Put the budget in the graph (`ret:maxMiB` on the app's `ret:MemoryBudget`
  wins over a slider), step the effect between interactions as idle time would, and choose a budget
  that makes eviction and compaction act. Assert the memory once a step has run, and allow the overshoot
  of one interaction before it: the next step is what measures it.
- **Compare a page with its first visit.** Shown again after eviction, it must render byte for byte as
  then. Let the views that follow their queries refresh first (a macrotask), or a live figure still
  says "Measuring…" on one visit and not the other.

The soaks, and what they measured:

- `test/soak.test.ts`: the shell on WAT, 3,528 events. The graph (188k triples), the live terms (79k),
  the engine's bookkeeping, the index, the DOM, the views, the runtime's and the store's caches, the
  rendered state and the retained streams stay flat; the WebAssembly memory reaches its high-water mark
  (67 MiB) in the first measured period and stays there.
- `test/soak-stores.test.ts`: the same session on N3 (function rules; the site's reactions written in
  SPARQL only are left out, as N3 cannot answer them), 3,528 events, and on the hybrid (function rules
  preferred), 2,520 events. Both stay flat, N3's dictionary included (71k terms). Before the dictionary
  was copied, it grew from 170k to 271k terms over 756 events, some 130 terms an event.
- `test/soak-site.test.ts`: every page of the site in three passes on WAT, within 200 MiB. Unbounded, a
  visit of every page reaches 337 MiB of WebAssembly memory and 1,109k triples (464 MiB as the effect
  counts it, 120 bytes a triple standing in for the heap that Node does not report). Within the budget,
  each pass reaches Elevated 4 to 8 times and Critical 1 to 3 times, on the heaviest pages, and
  compacts 7 to 9 times. The memory stays at 100 to 120 MiB of WebAssembly memory and 470k triples at
  most: 154 MiB at most once a step has run, and 206 MiB before it (the heaviest page adds 58 MiB). Every
  page shown again is byte-identical to its first visit, nothing owned is lost, and a pass takes some
  12 s, against 8 s unbounded (and 1 s once everything is kept).

- **Reload over the same storage.** Mount again with the same persistence backends, file store and
  offload storage, and compare what every enabled policy covers (`persistence.collect(policy)`)
  before and after. Blank nodes get new labels, so compare them by what they say.

`test/retention.test.ts`, `test/retention-policies.test.ts`, `test/retention-pressure.test.ts`,
`test/retention-evict.test.ts` and `test/reload-owned.test.ts` are worked examples of each.

### 8.9 Remembered state

Remembered state (`per:Policy`, [PERSISTENCE.md](../PERSISTENCE.md)) is data a person owns, so it is
kept until its policy says otherwise. A policy that should not keep things forever names a
`ret:Within` as its `per:retention`:

```turtle
ex:drafts a per:Policy ; per:scope per:Device ;
    per:construct """CONSTRUCT { ?d ex:text ?t } WHERE { ?d a ex:Draft ; ex:text ?t }""" ;
    per:retention [ a ret:Within ; tree:value "P30D" ;   # what was stored within 30 days
        ret:onExpiry ret:Offload ;                       # the default: set aside, not dropped
        ret:storageAmount 5000 ;                         # at most this many triples set aside
        ret:announce true ] .                            # say so, once a session
```

- **Measured from the data's age.** Each stored triple carries when it was stored, or last changed
  (the stored copy keeps the ages beside it, oldest first). A triple unchanged for longer than the
  duration expires even when the policy was written since. It is measured when the state is restored.
- **Set aside, by default.** What expires is not restored, and stays in the same storage beside the
  policy's copy (`<key>~aside`). `ret:recall` on the policy (Show older on its horizon) brings back the
  most recent of it, never over a value the graph holds now. Recalled, it keeps its age, so the next
  load sets it aside again unless it changed.
- **Dropped, only when the policy says so** (`ret:onExpiry ret:Drop`). A duration alone,
  `per:retention "P30D"`, is short for a `ret:Within` of it with `ret:Drop`.
- **Never silently.** The new copy is written before anything is removed. What cannot be set aside
  (storage refused) is restored after all. Every expiry is a `per:Expire` member of `per:StateLog`.
  The policy's horizon (`<policy>/~horizon`) has `ret:inMemory` (restored), `ret:offloaded` (set
  aside), `ret:dropped` and `ret:oldestKept`, so `c:HorizonList` lists it beside the streams. With
  `ret:announce`, the first time in a session that state is set aside or dropped raises `ret:Offloaded`
  or `ret:Dropped` on the policy. Its reaction (`per:AnnounceSetAside`, `per:AnnounceExpired`)
  announces it in the viewer's language. The host passes its bus for this:
  `persistence.attach(runtime, { bus })`.

`test/persistence-retention.test.ts` is the worked example.

### 8.10 References to a member

A member that leaves memory takes with it the statements elsewhere that point at it. Left behind,
they would point at nothing, and keep the member's IRI and their own triples alive. The graph says
which properties these are: a `ret:Reference` is a property whose object can be a member.

```turtle
ex:cause a ret:Reference .   # an app's own: ?s ex:cause ?member leaves with ?member
```

The retirement path (`RetainedStream.leave`, which every stream's append, recall, pressure relief
and load goes through) acts on it. For each member leaving, dropped or offloaded:

- **Finding them.** One match per marked property: the store's match on (?, property, member), in
  any graph. A retirement costs what refers to the member, never a scan. A reference on a member
  that leaves in the same step is that member's own, and leaves with its closure.
- **In the stream's graph** (a log member naming another: `beh:previous`, `src:of`), the statement is
  removed in the same write as the member. When the member is offloaded, the statement is stored
  with it.
- **In other graphs** (state in the input graph, a link from another log), it is removed through the
  runtime, in the same transaction where there is one. It is not stored, so it does not come back.
- **Recalled**, the stored references come back once the recall has brought every chunk in, each
  where both its ends are members in memory then. A walk from the log's head (`beh:latest`, then
  `beh:previous`) goes on into what came back, and a reference to what is still in storage, or no
  longer kept anywhere, stays out.

So no statement in the store points at a member that is no longer in memory. The framework's own
references, and why each is removed rather than kept:

| property | on | points at | graph | why it goes, and what a recall does |
|---|---|---|---|---|
| `beh:previous` | a log member | the member before it | the log's | The readers (`c:Timeline`, `c:StreamMembers`, announcements, `EventBus.recent`) stop where a predecessor is not a member, so nothing reads it past the horizon. Stored with an offloaded member and restored with it, so a walk from the head reaches what a recall brought back. |
| `beh:raisedBy` | a raised event | the event whose reaction raised it | the log's | Read once, when the raised event is recorded. Restored with a recall. |
| `beh:continued` | a continuing step | the member its change was recorded on | the log's | Read only on the newest member, by the next step of a run. Restored with a recall. |
| `src:of` | `src:Confirmed`, `src:Refused` | the `src:Write` it answers | the sync log's | Inspection. Restored with a recall. |
| `net:connection` | a WebSocket frame | its connection's entry | the capture's | Inspection: a frame whose connection left shows none. |
| `sem:about` | a stall event (change log) | its stall record (stall log) | the change log's | Inspection; the stall log keeps its own record or not. |
| `sem:startedBy` | a stall record | the change-log member that started the turn | the performance graph | Inspection; `sem:eventType` still says what kind of event it was. |
| `prov:wasInformedBy` | a state or sync log member | the change-log member that led to it | the persistence or sources graph | Provenance into another log, which is retained by its own policies. Not restored when that member is recalled. |
| `beh:undone` | the log (input graph) | an undone member | default | An undone member is stored without its recorded change, so it has no redo to offer once it left; a recall must not offer to undo it again either. Undo past the horizon recalls by sequence and is unaffected. (`beh:UndoLatest` still forgets one that is not a member, for a log restored without it.) |
| `dnd:refusedBy`, `c:refusedBy` | a draggable, a board's card | the refusal of its last drop | default | State that makes it shake: the shake has run long before its event leaves. Picked up again, it is cleared anyway. |
| `sem:lastHang` | a watchdog | the latest `sem:Unresponsive` | default | Nothing reads it after the announcement. |

What points at members and needs no mark:

- `tree:member` and the closures: they are the member, and leave as its closure.
- `beh:latest` on a log, and `sem:stall` on a watchdog: they name the newest member, which no policy
  retires.
- `ret:acknowledged` on a member (input graph) is about the member, not a reference to it; the change
  log's host takes it with the member, and stores it with it.
- Renderings and views (`ann:event` on a toast, a view's rows, `iv:deltaLog` ticks): derived, they
  follow the member out as any derived state follows its input. A view's delta log is its own output,
  bounded by the view, not by this path.
- `src:SyncLog` with the host's `logSize` instead of the graph's policy retires outside this path,
  as a host bound does.

`test/retention-references.test.ts` drives the change log through raises, undos, recalls and memory
pressure, and an app's own streams across graphs; `test/soak.test.ts` checks, after 3,500 events,
that nothing in any graph points at a member the streams let go.

### 8.11 Sweeping what nothing declares

What an app stores outlives what declares it. A policy renamed or removed, a page that declared one
and is gone, a kept file whose node nobody remembered, the history of a page that has closed: their
keys would stay in the browser for good. They are swept, by the effect that wrote them, under three
rules.

**Not before every declared graph has loaded.** A graph loaded later (the graphs of a server-rendered
site that declare what is stored, which come after its first page, §6.5) may declare what is stored. The runtime knows when they
are all in: `runtime.graphsLoaded` resolves once no hold is open, no sooner than a task after it was
first asked for. A host that loads graphs after start holds it (`runtime.holdGraphs()`) in the task
that made the runtime, and releases it once they are in and their remembered state is restored
(`persistence.restoreAdded()`). `mount({ graphsLoaded })` takes a promise for this. A load that fails
never releases it, and nothing is swept. Each sweep then runs once per page load, in idle time, and
reads what is stored, not what the app holds.

**Only the owner's own keys, and only what nothing declares.**

| owner | where | keys | declared by |
|---|---|---|---|
| Remembered state (`src/persistence.ts`) | each scope's storage: `per:Session` (sessionStorage), `per:Device` (localStorage), `per:Database` (IndexedDB `semblance`, store `state`) | `<prefix><policy>` (the copy), `<prefix><policy>#<i>` (chunks), `<prefix><policy>~aside` (set aside by its retention), `<prefix>enabled` (the switches, on the device), `<prefix>~declared` (the record below); `<prefix>` is `semblance:` unless the host gives one | a `per:Policy`, or a `nav:Dimension` carried by a `per:Scope`, in the trusted graphs |
| Offloaded history (`src/retention/offload.ts`) | `mount`'s `retention.storage`, by default IndexedDB `semblance-offload` | `semblance:ret:<run>\|<stream>\|<policy>\|<seq>` | the page whose run it is, while it is open |
| Kept files (`src/files.ts`, `src/file-store.ts`) | IndexedDB `semblance-files`, store `files` | the `file:handle` | a node with that `file:handle` and a `file:keptIn` in the graph (itself remembered state), or the page that kept it, while it is open |

Remote writes a store has not answered yet (`src/remote.ts`, keys `semblance:src:<source>\|<place>`
in the retention storage, #560) are a person's unsent changes: owned data, never swept, even when no
writable `src:Source` declares them any more. The remembered-state sweep leaves them, as it leaves
offloaded history (`semblance:ret:`), under the same default prefix.

Nothing else writes to storage: the pre-paint script (`src/web/remembered.ts`) reads remembered state,
navigation keeps its storage-carried dimensions through the persistence effect, and sandboxes keep
nothing.

Remembered state is swept by name, within the effect's prefix: the prefix is the app's namespace
(two apps on one origin already need their own, since their switches share `<prefix>enabled`). Of the
keys under it, only those that are remembered state are its: a name the record below knows, or a key
that holds a policy's copy, with its chunks and what it set aside. Another owner's keys under the
same prefix are left, and `semblance:ret:` and `semblance:src:` are never read as remembered state
at all, whatever they hold.

**Never what another page may still use.** Two tabs of the app may be open on different versions,
and an older version, or a page not visited for a while, declares what this one does not. So:

- *Open pages are marked* (`src/pages.ts`): each page marks itself open, under its owner's prefix and
  its run (`Runtime.run`), for as long as it lives. In a browser the marks are Web Locks: the browser
  releases them when the page closes or crashes, and `navigator.locks.query()` lists those of every
  page of the origin. A host or a test gives its own (`runtime.pages = memoryPages()`).
- *Remembered state is swept only while no other page of the app is open*, and only names no page
  has declared for the grace period: each storage keeps `<prefix>~declared`, when each stored name
  was last declared. A page stamps what it declares; a name the record does not know (stored before
  there was one) starts its clock when a page first finds it. A name unstamped for 30 days
  (`SWEEP_GRACE_MS`; `new Persistence(…, { sweep: { graceMs } })`) goes, its copy last; `sweep: false`
  turns sweeping off. The record is written over what another page stamped meanwhile, the later
  stamp of each name winning, so a lost write only delays a sweep.
- *A run's offloaded history is swept once its page has closed* (its mark is gone). Without marks
  (no Web Locks) a run keeps it for a day after it started (`graceMs` of the retention options).
- *A kept file no graph names is freed once the page that kept it has closed*: a record says who
  kept it (`keptBy`, the run) and when (`keptAt`). One kept before records said so is held while any
  other page that keeps files is open. Without marks, a file is held for a day after it was kept
  (`graceMs` of the files options).

`test/sweep.test.ts` is the worked example: an undeclared policy past its grace goes, with its
chunks and what it set aside, only after a graph loaded later is in, while the policy that graph
declares is restored; one within its grace, one the record did not know and another owner's keys
stay; nothing goes while another page is open, or when the late graph never loads. Files and
offloaded history are held for an open page and freed for a closed one (`test/retention.test.ts`,
`test/reload-owned.test.ts`).

## 9. Owned data out of memory (#668)

**Built (#668).** The vocabulary is in `ontology/layers/retention.ttl`; what changed from the design
while it was built, and what is not built yet, is §9.11. The site's Archive example
(`demo/gallery/_ex-archive.ttl`) is a fragmented collection read through a window.

Retention never drops owned data (§1, §5.2), and persistence writes it to storage, but the store
still holds every triple of it: a large chat, sheet or document grows the page's memory without a
ceiling, and the memory budget can only evict derived state around it (§6.3). History already leaves
memory and comes back (§6.2). This section does the same for owned data, under one constraint that
history does not have: **a rule, view or reaction never answers from part of the data as if it were
all of it.**

| question | decided |
|---|---|
| The unit | A **fragment** of a collection: a run of its members, each with its closure, in the collection's order, of about 2,000 triples (§9.1). |
| What says it may leave | The collection, in the graph: `ret:Fragmented`, with its fragments' order and size. Nothing else leaves (§9.2). |
| Where it goes | The collection's own fragments in IndexedDB, which are its persistence too: a fragment is written before it leaves. Only to persistent storage, unless the collection says otherwise (§9.3). |
| What a reader sees | Every rule, view and reaction is classified once, by its SPARQL, as a **windowed**, **summary**, **partial** or **whole** reader of each fragmented collection. None of them can see part of what it reads as all of it (§9.4). |
| How it comes back | By a reader's need: a window's fragments, or all of them for a whole reader while it is shown. A write to a member not in memory waits for its fragment (§9.5). |
| What leaves, and when | Fragments no reader needs, least recently needed first: beyond `ret:keepOwned` at every level, and in pressure step 3 (§9.6). |
| A refused or full storage | Nothing leaves that is not stored; what cannot be stored stays, marked unsaved; a fragment that cannot be read back is said, never shown as empty (§9.7). |
| The hook on change | Keyed by graph: a change elsewhere pays one lookup (10–40 ns, against a 25–70 µs tick). Measured in §9.8. |

### 9.1 The unit: a fragment of a collection

Owned data that grows without a ceiling is a collection: a chat's messages, a sheet's rows, a
document's blocks, a list of documents. A fragment is a run of a collection's members in its order, each
with its closure (the member, the IRIs minted under it, `<member>/~…`, and the blank nodes they reach,
as a stream member's closure is, §8.1), sized by triples, never splitting a member. Fragments are split
when they grow past twice their size and merged when they fall under half of it, as a B-tree's leaves
are. A collection of documents whose own content is large is two collections: the documents, fragmented by
document, and each document's blocks or rows, fragmented by position.

Each fragment has a node that stays in memory whatever its fragment does: its range in the collection's order,
its member count, whether it is in memory, and its summary (§9.4). Some ten triples a fragment, so the
nodes are about 0.5% of the data at 2,000 triples a fragment: owned data can be some 200 times what memory
holds before the nodes alone fill it.

Rejected:

- **A named graph per document.** One graph can be larger than the budget (one chat, one sheet), and
  while it is out nothing says what it holds. #545 also found that moving data into graphs changes what
  every rule reads.
- **A `per:` scope or policy.** A scope is where data is stored, not what is read together, and a
  policy's copy is one value restored whole when the page loads.
- **A subject's description.** Knowing where each member is would keep an entry per member in
  memory, which grows with the data this is meant to bound.
- **Transparent paging**, a buffer pool under the engine that fetches whatever a match reaches.
  IndexedDB is asynchronous and a tick is synchronous, so a fetch would stop a turn, and any rule that
  scans a collection would fetch all of it.

### 9.2 What says it may leave

```turtle
# Sketch (not in ontology/): a collection whose members may leave memory, a fragment at a time.
ex:Chat a tree:Collection , ret:Fragmented ;
    ret:graph <urn:example:chat> ;      # its members' triples, in a graph of their own (default: the collection's IRI)
    ret:fragmentBy ex:sentAt ;          # the fragments' order (default: ldes:sequencePath, then the member's IRI)
    ret:fragmentTriples 2000 ;          # about this many triples a fragment (default)
    ret:follows ex:replyTo ;            # a member's link whose target is needed with it (§9.5)
    ret:summary ex:ChatFigures .        # what each fragment's node says of its members (§9.4)

# Maintained by the effect, in urn:semblance:retention; one node per fragment:
<urn:example:chat/~fragment-12> a ret:Fragment ; ret:of ex:Chat ;
    ret:first "2026-03-01T09:12:00Z"^^xsd:dateTime ; ret:last "2026-03-02T17:40:00Z"^^xsd:dateTime ;
    ret:count 128 ; ret:loaded false ;
    ex:unread 3 .                      # its summary's figures
<urn:example:chat/~fragment-14> ret:holds <urn:example:chat/~m-…> .   # members of a fragment in memory, one triple each
```

- **The collection says it, once.** Nothing leaves memory that its collection does not declare
  `ret:Fragmented`, which settles ground rule 1 (never a host constant) and gives the readers' check of §9.4
  a boundary to check against. A collection that is not fragmented stays as it is today.
- **Its members are in a graph of their own.** The rules' default graph is the union of the runtime's
  input graphs (IVM.md §6.10), and an app's own named graph is not among them: a rule reads it only
  through `GRAPH`, so which rules read a fragmented collection is in their text.
- **One order.** A window in another order (sort by another column) reads the whole collection
  (§9.4); an app that needs two orders keeps a second collection that refers to the first, as a
  database keeps a secondary index.
- **Fragments are TREE nodes.** `ret:Fragment` is a `tree:Node` and `ret:first`/`ret:last` are what a
  `tree:Relation` would say of its range, so a fragment node reads as TREE describes a fragment, with no
  new kind of thing for a reader to learn.

Rejected: a `mount` option (ground rule 1); paging whatever grows past a size (a collection's readers
would change kind without its author knowing); #545's `ret:keepsGraph`, which marks what stays and
takes everything else, the reverse of what owned data needs.

### 9.3 Where it goes: the collection's own fragments

A fragmented collection is persisted by its fragments, in IndexedDB (a `per:Database` scope): each fragment's
triples as one Jelly stream (as offloaded history is, §6.2), its node, and an index of members to
fragments, all of it in storage. Leaving memory is then only dropping the copy in memory of a fragment whose
stored copy is current, as a buffer pool drops a clean page.

- **Written before it leaves.** A fragment changed since its last write is written first, in idle time,
  and leaves only once the write succeeded. A change is written as a chunk on the stored fragment (as
  remembered state is, PERSISTENCE.md), and the fragment is written whole once its chunks outgrow it, so a
  write costs the change. A fragment's record, its node and its members' entries change in one IndexedDB
  transaction: they are never seen half written.
- **A page load restores only the nodes.** A reload reads the fragment nodes (O(fragments)), not the
  data, and windows load what they show. Today a remembered collection is restored whole first.
- **Only to persistent storage.** The first time a collection would move a fragment out, the effect asks for
  persistent storage (`navigator.storage.persist()`). Where it is not granted, fragments do not leave, the
  collection stays in memory, and pressure goes on to its later steps, said in the Memory tool
  ("Kept in memory: this browser has not granted persistent storage"). `ret:bestEffort true` on the
  collection lets fragments leave to best-effort storage, a risk its app states in the graph.
- **Two tabs.** A chunk is a delta applied to the stored fragment in a transaction, never a fragment written
  from a copy read earlier, so two tabs editing one collection do not overwrite each other's triples.
  A tab that wrote a fragment tells the others (`BroadcastChannel`), and one that holds that fragment in
  memory reads it again.
- **Migrations.** A fragment records the versions it was written under, and loading it applies the
  renames since, as restoring remembered state does (`migrateQuads`).
- **Swept** as remembered state is (§8.11): fragments of a collection no page of the app has declared for
  the grace period, while no other page of the app is open.

Rejected:

- **History's offload storage.** It is per run and swept when the page closes (§8.11); owned data is
  not history.
- **A copy in persistence beside fragments in an offload store.** Two copies of the same data, written
  twice, that can disagree. A `per:Policy` whose `per:construct` reads a fragmented graph is refused by
  its shape: the fragments are that collection's persistence.
- **Best-effort storage by default.** Under storage pressure the browser may clear it, and while a
  fragment is out, storage holds the only copy (§5.2: nothing is removed on a person's behalf).
- **The origin private file system.** IndexedDB already gives transactions over several keys; OPFS's
  synchronous handles exist only in workers.

### 9.4 What a reader sees: never part of it as all of it

Leaving memory is a removal as the engine and the views see it: what they hold over a fragment goes with
it, so they hold nothing over what is out. Every rule, view and reaction that reads a fragmented graph is
classified once, when it is loaded, from its SPARQL (the function twin agrees by parity, ground rule
3; a rule with only a function is a whole reader):

| reader | what its text does | what it sees | example |
|---|---|---|---|
| **Windowed** | every pattern in the fragmented graph has as subject `$this`, a member a `ret:Window` shows (`ret:shows`), or a `ret:follows` target of one | the members it is shown, always in memory: a window moves only once its fragments are in | a chat's message list, a grid's rows, a message's rendering, a quoted reply |
| **Summary** | reads fragment nodes, not the fragmented graph | every fragment's figures, in memory or not | "3 unread", a column's total, a scrollbar's length |
| **Partial** | declares `ret:partial true` | what memory holds, and the fragment nodes, which say what it does not | search in the loaded messages, with "Search older messages" |
| **Whole** | anything else | all of the collection: while it is evaluated (its focus shown), every fragment is needed, and its focus is parked, as hidden work is, until they are in | a statistics page over every message |

```turtle
# Sketch: a window (the effect writes ret:shows once its fragments are in), and a summary.
<urn:example:list/~window> a ret:Window ; ret:over ex:Chat ; ret:size 50 ;
    ret:endsAt ret:Newest .   # or a member: where the window ends (a person scrolled back)
ex:ChatFigures a ret:Summary ; ret:construct """
  CONSTRUCT { ?fragment ex:unread ?n } WHERE {
    { SELECT ?fragment (SUM(IF(?read, 0, 1)) AS ?n)
      WHERE { ?fragment ret:holds ?m . GRAPH <urn:example:chat> { ?m ex:read ?read } } GROUP BY ?fragment } }""" .
# A total is a view over the fragments' figures: one fragment's change is a row's change.
#   SELECT (SUM(?n) AS ?unread) WHERE { ?p ret:of ex:Chat ; ex:unread ?n }
```

- **Summaries combine.** A summary is `COUNT`, `SUM`, `MIN` or `MAX` grouped by fragment, so a total over
  fragments is the same aggregate over its figures (an average is a sum over a count). While a fragment is in
  memory its figures are a maintained view of it, the one reader of the graph the framework hosts per
  fragment (through `ret:holds`); the effect copies them onto the node, and when the fragment leaves
  they stay there and in its stored record as they last were. That is right, because a fragment out
  of memory does not change (§9.5).
- **Order is the fragment order.** A window follows `ret:fragmentBy`; a filter in the window loads fragments in
  order until the window is full, and those that gave it nothing leave first.
- **A whole reader is allowed, and costs what it reads.** It is correct, and it keeps the collection
  in memory while it is shown. The Memory tool names it as what holds the collection in.
- **Persistence and reactions are readers too.** A reaction's `WHERE` is classified as a rule is; a
  whole one waits for its fragments, as a held write does (§9.5).

Rejected:

- **Loading what a rule could read before it runs.** Not decidable cheaply from a query, and a rule
  that scans reaches every fragment.
- **Leaving memory unseen by rules and views** (no −1s when a fragment goes). The views' state would keep
  the rows (a join's arrangement is the data again), and any evaluation after it would see less and
  answer wrongly.
- **Persisting each view's state.** A join's or a `DISTINCT`'s state is the size of its input; only
  aggregates that combine stay small, and those are what summaries are, without storing a view's
  internals.
- **Answering from memory and saying so after.** A wrong answer shown for a moment is still shown.

### 9.5 How it comes back

A fragment comes back when a reader needs it:

- **a window** needs the fragments its range covers, and the targets of their members' `ret:follows`
  links (one hop: a reply's quote, not the thread behind it);
- **a whole reader** needs every fragment, while it is evaluated;
- **a location** that names a member (a link to one message) is a window of one;
- **`ret:needs`** (§6.5) naming a fragmented collection, on a node or a class while it is shown, is a
  whole need, which suits a small collection; a large one is reached through windows.

The effect reads the fragment and its chunks, decodes them, and applies them as one change to the
collection's graph, off the interaction. Until then a window keeps showing what it showed, with
`ret:loading true` on it, which its component shows; a parked reader shows its component's loading
state. Nothing evaluates over a fragment it needs while the fragment is still out.

**Writes to what is out.** A write into a fragmented graph goes to the fragment of the member it is about (its
subject, or the member its subject was minted under). That fragment is either in memory, or the write is
**held**: the member's fragment is found in the stored index and loaded, then the write is applied, and
later writes to that collection wait behind it, in order. Rules and windowed reactions only touch
members in memory; the writes that can be held are a remote source's, the host's, and an Undo whose
recorded change is on a member whose fragment has left. A new member is one whose write adds its
`tree:member`; it goes to the fragment its order puts it in.

Rejected: bringing a fragment back in the same change (#545's `Runtime.onBeforeApply`). That needs the
data in memory already, as the app's own Turtle was; here the copy is in storage, which answers later.

### 9.6 What leaves, and when

Fragments that no reader needs leave memory, least recently needed first, and of those the ones already
stored first (leaving costs them nothing):

- **At every level**, beyond `ret:keepOwned` on the budget: the triples of fragments no reader needs that
  memory keeps anyway, so a long session stays flat without reaching Elevated (as `ret:keepDerived`
  does for renderings, §8.5).
- **In pressure step 3** (§6.3), beside offloading history: at Elevated, down to half of
  `ret:keepOwned`; at Critical, every fragment no reader needs.

A fragment a reader needs never leaves. Its figures are on the collection's horizon (`ret:inMemory`,
`ret:offloaded`, and `ret:pending` for changes not yet written), so `c:HorizonList` and the Memory
tool list fragmented collections beside streams.

### 9.7 A refused or full storage

The rule of §5.2 holds as it is: nothing is removed on a person's behalf.

- **A write refused** (quota, a storage error): the fragment stays in memory, unsaved (`per:unsaved` on
  the collection, counted on its horizon), and a `ret:Pressure` is raised on the collection; its
  reaction announces it once ("Not saved on this device"), with a way out: export the collection
  (Jelly or Turtle), delete from it, or grant persistent storage. The next write tries again.
- **Storage full** means fragments cannot leave: memory stays above the budget, pressure goes on to steps
  4 and 5, and `onRetention({ reason: 'memory' })` is asked as today.
- **A fragment that cannot be read back** (storage cleared by the person or the browser, a disk error):
  its node stays, with its count and its last figures, marked `ret:lost`. A window over it shows the
  loss ("128 messages could not be read from this browser's storage"); a whole reader's focus shows it
  too, rather than an answer without them; the loss is announced. A summary still counts them, since
  their figures are what was last known.

### 9.8 What the hook on change costs

Measured on the WAT store in Node, with 10,000 todos (50k triples) in the default graph, a chat of
20,000 messages (300k triples) in its own graph, a count view over the todos and a window view of 50
messages (a prototype, not in the repository):

| what | cost |
|---|---|
| A tick of a change elsewhere (a todo toggled) | 25–31 µs; the hook (is a fragmented graph in this tick?) 10–40 ns |
| A tick of an edit of a message in memory | 71–72 µs; the hook (its fragment, marked changed) 100–160 ns for two triples |
| A fragment of 128 messages (1,920 triples) as Jelly | 33,751 bytes (17.6 a triple); encoded in 4.5–5.7 ms, decoded in 1.0–1.2 ms |
| That fragment out of the store, and back | 3.1–3.8 ms out, 1.5–1.8 ms back, as one change each |
| The window moved by 50 messages | 0.6–0.7 ms |
| What leaving frees | 299,520 triples out: the engine's live estimate from 78.5 to 19.8 MiB, about 206 bytes a triple, besides the JS heap's share (about 250 bytes a loaded triple, §8.5) |

The hook is keyed by graph: the runtime already hands its listeners each tick's change by graph
(`Runtime.onInput`), so a change to any other graph pays one lookup, and a change to a fragmented graph pays
one lookup per triple. Encoding, writing, reading and decoding are off the interaction, in idle time;
IndexedDB's own time is not measured here. The readers' classification runs once per rule text, when
it is loaded, and a parked reader costs one check when its focus is evaluated. #545's hook, by
contrast, looked at every change's added objects and the rendered tree's new children, on every
interaction.

### 9.9 Prior art

- **Database buffer pools** page fixed-size units in and out, least recently used first, and write a
  dirty page before evicting it: the unit and the order of §9.1 and §9.6.
- **B-trees with summaries**: a counted B-tree, and Zed's `SumTree` (a B+ tree whose nodes carry a
  combinable summary of what is below them), answer totals and seeks without reading the leaves: the
  fragment nodes and summaries of §9.4.
- **TREE** fragments a collection into nodes whose relations say what each holds, so a client knows
  which to fetch: the fragment nodes are TREE nodes (§9.2).
- **Sync engines.** Replicache held a client's whole view in memory and documented a size ceiling
  for it; its successor, Zero, holds what the app's queries reach and says whether a result is
  complete or not yet: the partial reader of §9.4, declared. Notion loads a page's blocks a chunk at
  a time as it is read.
- **Virtualized lists** render a window and size the scrollbar from a count: a window and a summary.
- **Operating systems' virtual memory** pages transparently, faulting on access, which needs a
  synchronous fetch; rejected in §9.1.
- **Browsers' storage** clears best-effort origins under pressure and exempts persistent ones
  (`navigator.storage.persist()`): §9.3.

### 9.10 How it would be checked

- **Conservation.** For each fragmented collection: members = in memory + stored + pending, and after a
  reload every member is in storage, under critical pressure and a refusing storage
  (`test/reload-owned.test.ts` grows a case).
- **A soak with owned data larger than the budget**: a chat several times the budget, read through a
  window and edited throughout; memory stays within the budget, and every window shown again matches a
  store that holds every message.
- **Never part as all.** For each reader kind, a fragment out of memory: a windowed reader shows loading
  then the fragment, a summary is unchanged, a partial reader sees less and says so, a whole reader is
  parked; never an answer that differs from a store that holds everything.
- **Cost.** An edit costs the same with 1 and 1,000 fragments out (`test/cost.test.ts`); a change to
  another graph does no per-triple work for the fragmented one.
- **Faults.** A refused write, a storage cleared under a fragment, a decode that fails (`test/faults.test.ts`).

### 9.11 As built: what changed, and what is not built yet

- **Members are minted under their collection** (`<collection>/~…`), and that is how a write finds its
  collection. A write in the input graph whose subject is minted under a fragmented collection, or that
  adds `<collection> tree:member ?m`, is moved to the collection's graph (`Runtime.router`), so a
  reaction adds a member as it adds anything else (the Archive's Add). The router costs a change in the
  input graph one prefix check per triple while a fragmented collection is declared, and nothing
  otherwise.
- **A `per:Policy` that stores a fragmented graph is turned off** (`per:enabled false`) and said once,
  rather than refused by a shape: the shape could only reject the whole graph.
- **Unsaved is a figure of the horizon** (`ret:unsaved` on `<collection>/~horizon`, beside
  `ret:inMemory`, `ret:offloaded`, `ret:pending`), not `per:unsaved` on the collection, so
  `c:HorizonList` shows it with the rest. The announcement says "not saved"; exporting or deleting from
  the collection is the app's.
- **Fragments that may not leave say so**: where persistent storage is not granted and the collection is
  not `ret:bestEffort`, `ret:KeptInMemory` is raised on the collection once and announced.
- **Readers.** A rule's kind is decided per rendering slot from the SPARQL texts of its rules (a rendering
  with only a function rule has none, and reads nothing through `GRAPH`, so it is no reader). A
  **variable graph** (`GRAPH ?g`) is no read of a collection: it ranges over the named graphs in memory,
  as `ret:partial` does; a walkthrough's check that a triple is in no named graph would otherwise keep
  every collection in memory on every page that shows one. A reader that means a collection names its
  graph. A `GRAPH` block inside a subquery is a whole read. Reactions now read
  `urn:semblance:retention` too (a window's `ret:shows`, the fragments' nodes), as rules do.
- **A whole reader waits by its focus.** The engine asks before evaluating each rule and focus
  (`Engine.waits`); one that waits keeps what it derived and is evaluated once the last fragment is in.
  A whole reaction's event waits on the bus, with later events behind it, in order.
- **Storage** is `semblance-fragments` in IndexedDB: per fragment a Jelly base and change chunks (a delta,
  applied in the transaction that writes the node and the members' entries), rewritten whole past 64
  chunks or when the chunks outgrow it. `browserFragments` (`src/web/fragments.ts`) wires it for a host
  that does not use `mount`.
- **Not built yet** (#685): two tabs (a `BroadcastChannel` note when a tab writes a fragment), the
  versions a fragment was written under and its migration on load, the sweep of collections no page
  declares, `ret:needs` naming a fragmented collection, and a location that names a member as a window
  of one.
- **Checked by** `test/fragments.test.ts` (fragments, windows, held writes, routing, split, summaries,
  whole readers and reactions, the classification), `test/fragments-soak.test.ts` (twenty times
  `ret:keepOwned`: memory stays at it, a batch costs what the first did, a reload has every member; an
edit asks the store the same with 4 and 80 fragments out of memory) and
  the two cases in `test/faults.test.ts` (a refused write, an unreadable fragment).

## Appendix: the questions as they were asked

1. **Undo.** Should it get its own history per document (recommended), or stay on the change log with
   a larger bound, so that unrecorded and non-undoable events stop taking its slots? Should undo history
   be remembered across reloads?
2. **The derived budget.** Should it be measured in triples, bytes, or a number of parked pages? What
   should the site's default be? Should the text projection share it?
3. **Archives.** Should archived history load back into the live graph, or only be viewable and
   exportable?
4. **Ask's default** when nobody answers. The proposal: history drops with its horizon shown, and data
   is never dropped. Is there any history the person must be asked about?
5. **Stale storage keys** of undeclared policies. Sweep them, or keep them, since they may be owned
   data of a graph not loaded yet? The proposal: never sweep data scopes; list them in the inspector.
   (Decided: swept, once every declared graph has loaded, after a grace and never while another page
   of the app is open; §6, §8.11.)
6. **Is the change log person-facing?** Should crossing its horizon announce, or only show in the log's
   own view?
7. **The server's warm runtime.** Should it run `maintain` between requests, recycle, or both?
8. **Names.** A new `ret:` layer, or an extension of `beh:` and `ldes:`?
