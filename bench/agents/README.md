# What a fresh agent makes of Semblance

Agents told to "use Semblance" used a handful of its components and wrote their own CSS over the rest
(#706). This measures it: an agent with a clear context gets an empty project with the package
installed and a brief that says what the page is for, never which components to use. Change the guide
(`docs/USING.md`), the check (`src/check/`) or the package's README, then run it again.

| | |
|---|---|
| `briefs/` | what to build, as a product owner would say it; `_task.md` goes before each |
| `data/` | each brief's data, made by `make.py` |
| `needs.json` | what each brief needs, and the component classes that meet it |
| `template/` | the project the agent starts in |
| `run.sh` | one run: `run.sh <claude\|codex> <brief> <new directory> <directory of tarballs> [model]` |
| `score.ts` | a built app: needs met, component classes, own components, style rules, CSS, host code, invented terms |
| `shot.ts` | pictures of the built pages, wide and at phone width: `npx tsx bench/agents/shot.ts <out> <run…>` |
| `cost.py` | what the run took, and how much of it was reading the package |

```bash
npm run build:package
npm pack --ignore-scripts --pack-destination /tmp/tars
(cd packages/rdf-engine-wat && npm pack --ignore-scripts --pack-destination /tmp/tars)
bench/agents/run.sh claude jobs /tmp/runs/jobs /tmp/tars claude-sonnet-5-5
npx tsx bench/agents/score.ts jobs /tmp/runs/jobs
python3 bench/agents/cost.py /tmp/runs/jobs
```

What it measured so far: [RESULTS.md](RESULTS.md).

An `AGENTS.md` beside the tarballs is copied into the project: the instruction README.md suggests for one.

**`intake` is held out.** Do not read an intake run to improve the guide: it says whether what was
learned on the others carries over. `needs.json` was written before the guide, and changes only when a
brief does.

**What it does not say.** A run is one sample, and a score counts classes: a component can be there and
badly used, or rightly absent. Look at the pages too (`shot.ts`). The agents can not open a browser. Codex reads the
operator's own global instructions (`~/.codex`); Claude reads none. A run costs a few dollars and takes
about ten minutes.
