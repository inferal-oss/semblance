---
name: release-review
description: Review the whole Semblance repository before a minor release - five read-only area reviews (engine, views, behaviour and retention; rendering, hosting, server rendering and safety; the ontology against AGENTS.md's ground rules; performance; packages and docs), the top findings verified in the code by the coordinator, then filed as issues under one tracker issue ordered by what must land before the tag. Use before each minor release (0.x.0), when asked for a release review, a pre-release audit or a review of the whole repository.
---

# Release review

Before each minor release, the whole repository is read once against AGENTS.md, by area, and what
is found lands as issues before the tag (or after it, when nothing a consumer relies on changes).
You coordinate the review: you brief five reviewers, verify what they report, and file it. You do
not fix anything here; the plan-coordinator skill hands the filed issues to workers.

Read `AGENTS.md` and `docs/LESSONS.md` first. The release itself (the release commit, the tag,
publishing) is not part of the review: it waits for the maintainer's go-ahead (`docs/RELEASING.md`).

## 1. Prepare

```bash
git fetch origin && git log -1 --format='%h %s' origin/main     # the commit under review
gh issue list -R inferal-oss/semblance --state open --limit 200 --json number,title \
  | jq -r '.[] | "#\(.number) \(.title)"'                         # what is already tracked
npx tsc --noEmit && npm run versions -- --check                   # the cheap checks, once
```

Review a fixed commit of `main` after the last batch has landed and its full-suite run is green or
its failures are filed. Put the open issues' list in every brief, so nothing tracked is reported again.

## 2. Five reviewers, read-only

One reviewer per area, all at once: in Claude Code, subagents (the Agent tool, five calls in one
message); in Codex, five tasks. Each gets the common brief and its area.

**Common brief** (fill in the commit, the version and the open issues):

> You review Semblance (github.com/inferal-oss/semblance) at `<sha>` for the `<version>` release.
> Read-only: read code and docs, run probes and at most a few targeted tests through
> `scripts/test-queue.sh`; never edit, commit, push or file anything. Read AGENTS.md (the ground
> rules) and docs/LESSONS.md first. Already tracked, do not report: `<open issues>`.
> Report **at most ~12 findings**, most severe first, each one checked in the code:
> - a title that states the defect;
> - severity: breaking once published, broken in a common path, wrong at an edge, cost, or
>   consistency;
> - `file:line` of the cause (more than one if needed);
> - the failure scenario: concrete input or steps, and what goes wrong;
> - confidence: high (reproduced, or traced end to end), medium (traced, not run), low (suspected);
> - the ground rule it falls under, and whether a check exists that should have caught it.
> Then a few lines on what holds up well in your area, and what would have made this review faster.

**Areas:**

1. **Engine, views, behaviour, retention.** `src/engine/`, `src/view/`, `src/behaviour/`,
   `src/retention/`, `rdf-engine/host/`; docs/IVM.md, docs/VIEWS.md, docs/RETENTION.md. Error
   paths (a rule, a reaction, a timer or a query that throws: what is left applied), incremental
   results against evaluation from scratch (counts, aggregates, ordering, `DISTINCT`), the
   scheduler, retention's bounds and recall.
2. **Rendering, hosting, server rendering, safety.** `src/render/`, `src/web/` (mount, takeover),
   `src/server/`, `src/node/site.ts`, `src/node/vite.ts`, `bin/`, `src/sandbox.ts`, `src/safety.ts`;
   docs/SSR.md, docs/SAFETY.md, docs/WORKERS.md. Every combination the docs call supported (mount
   options × server rendering × authored content), escaping, what reaches a client on error, leaks
   on failure, worker exits.
3. **The ontology against the ground rules.** `ontology/`, `src/components/`, `src/layers/`. Each
   rule of AGENTS.md in turn, over every component and layer: SPARQL and twin (and what they say,
   not only that they agree), identity, generality, phrases in every language, ARIA patterns and
   keys, slugs, groups, shapes, one declaration per term, versions.
4. **Performance.** Rule 6 on the default store: cost of an interaction against the size of the
   app and its history, per-tick work, startup, constant factors. Measure with what exists
   (`test/*cost*.test.ts`, `npm run bench`, `scripts/interactions.ts`, `scripts/views-measure.ts`),
   under an ARM lease or the queue; say which store each number is from.
5. **Packages and docs.** `package.json` `exports`, `packages/`, `scripts/build-package.ts`,
   `scripts/pack-check.ts` (run `npm run pack:check`), the npm READMEs, CHANGELOG.md, docs/, AGENTS.md.
   What a consumer gets from the tarball at run time (dependencies, each export's types per
   condition), and every fact the docs state against the code (versions, the engine ABI, paths,
   scripts, options).

## 3. Verify before filing

A reviewer's finding is a lead, not a fact. Take the top findings of each area (all of severity
"breaking" or "broken in a common path", then the rest by confidence) and, for each:

- open its `file:line` and follow the failure scenario through the code; run it when a test or a
  probe can show it in minutes;
- mark it **confirmed**, **refuted** (drop it, and say why in the tracker's notes) or **unclear**
  (file only once traced; otherwise ask the area's reviewer a precise question);
- merge findings that share a cause across areas, and correct the severity.

## 4. File

- **One issue per cause, grouped by files**, so one worker can take each: what is wanted, the cause
  with `file:line`, the failure scenario, and a task list that starts with the test that fails
  before the fix. Link it from #8.
- **One tracker issue**, `<version> review: correctness, consistency and performance`, linked from
  #8's In progress, with sections:
  - **Before the tag**: breaking once published, or broken in a common path.
  - **`<version>`.x**: fixes and additions that leave every graph and call meaning what it meant.
  - **What the review taught**: for each finding a check should have caught, the lesson (an entry
    in docs/LESSONS.md) and the check (an issue, under the ground rule it enforces).
  - a line on what holds up well, from the reviewers' reports.
- Then hand the issues to workers (plan-coordinator) and record the order in #8.

Write every issue in the project's voice (AGENTS.md): the defect, the cause, the need.
