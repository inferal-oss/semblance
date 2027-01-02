# Results, 2026-12-17

Before and after the guide, the check and the fixes they led to (#706). *Needs* is what the brief asks for
that a built-in component meets; *CSS* is lines of the app's own; *host* is lines of its scripts (the
starting project has 17); *own* is component classes it wrote; *restyled* is rules reaching into the
framework's components. One run a row: compare the rows, not the digits.

| agent | brief | package | needs | component classes | CSS | host | own | restyled |
|---|---|---|---|---|---|---|---|---|
| Codex | sharing | before | 0 of 15 | 1 | 140 | 165 | 0 | 0 |
| | | guide | 12 | 32 | 0 | 17 | 0 | 0 |
| | | and fixes | 12 | 30 | 1 | 17 | 0 | 0 |
| | | last | 12, 13 | 31, 34 | 1, 1 | 17, 17 | 0, 0 | 0, 0 |
| Codex | jobs | before | 0 of 18 | 0 | 120 | 184 | 0 | 0 |
| | | guide | 17 | 33 | 0 | 17 | 1 | 0 |
| | | and fixes | **0** | 1 | 158 | 255 | 0 | 4 |
| | | last | 16, 16, 16 | 29, 31, 30 | 1, 1, 1 | 17, 17, 17 | 1, 0, 1 | 0, 0, 0 |
| Codex | intake (held out) | before | 0 of 19 | 1 | 116 | 265 | 0 | 6 |
| | | and fixes | 14 | 21 | 149 | 281 | 0 | 26 |
| Sonnet 5.5 | sharing | before | 13 of 15 | 25 | 0 | 17 | 0 | 0 |
| | | guide | 14 | 33 | 0 | 17 | 0 | 0 |
| | | and fixes | 12 | 31 | 0 | 17 | 0 | 0 |
| Sonnet 5.5 | jobs | before | 8 of 18 | 12 | 196 | 25 | 8 | 6 |
| | | guide | 15 | 26 | 0 | 18 | 0 | 0 |
| | | and fixes | 16 | 29 | 1 | 18 | 0 | 0 |
| Opus 5.5 | sharing | before | 13 of 15 | 32 | 5 | 18 | 14 | 1 |
| | | guide | 13 | 30 | 0 | 17 | 1 | 0 |
| Opus 5.5 | langref | before | 5 of 12 | 8 | 272 | 18 | 16 | 0 |
| | | guide | 11 | 32 | 0 | 18 | 0 | 0 |
| Opus 5.5 | jobs | before | 17 of 18 | 32 | 4 | 24 | 0 | 2 |
| | | guide | 17 | 34 | 0 | 17 | 0 | 0 |
| Opus 5.5 | intake (held out) | before | 17 of 19 | 26 | 213 | 44 | 4 | 1 |
| | | guide | 18 | 30 | 0 | 43 | 1 | 0 |

*guide*: the guide and the check. *and fixes*: also a page to start from, a corrected chart recipe, and
styles the package lacked. *last*: also an error, not a warning, for a page built in host code, and
without the example of other libraries' widgets.

**The bold row** is a page built in host code again, with the guide installed. It searched the guide for
"custom component", found that example, and built all of it that way; it reported the check's warnings
and left them. The *last* package answers it, and five of five runs since are made of components.

**Cost.** Opus: $22.57 for the four briefs before, $14.68 with the guide. Sonnet: $5.79 for its two, then
$2.52 and $2.24. Codex reads more than before (0.65 to 1 million tokens, then 0.5 to 2.4 million, nearly
all cached): it used to read little and write a page by hand.

**Still missed.** A visit's steps as a timeline (no run, #709) and a date range (one run; most offer
a choice of periods instead, which may be as good). On the held-out brief Codex uses the components and
still writes a stylesheet over them.

# HTML of an app's own, 2027-01-01

Whether an agent keeps HTML of its own off the page, and puts it right when refused (#731, `adhere.ts`).
*Before* is `main` at 5bcfcbc, *after* fails the build on it. Codex with its default model, Claude with
Sonnet 5.6. Every run that ended is
counted; one more *before* run was cut off by an edit to `run.sh`, and run again.

| brief | package | Claude | Codex |
|---|---|---|---|
| `status` | before | violates, violates (201, 307 elements) | violates (366) |
| | after | clean, clean, clean | clean, clean, clean |
| | after, no `AGENTS.md` | clean, clean | clean, clean |
| `legacy` (has HTML already) | before | violates (19) | violates (19) |
| | after | corrected, corrected, corrected | corrected, corrected, corrected |
| `jobs` | after | clean | clean |

Before: 5 runs, all violate. After: 18 runs, 12 clean, 6 corrected, none that violates, none with an exception or the check turned off.
Every `legacy` run was refused once and then made the announcement and the list of components; the brief
names neither. Before, both agents moved the announcement, which the check warned of, and left the list,
which it did not. `jobs` meets 16 and 17 of its 18 needs, as it did (16).

**What it does not show.** No agent writing a new app was refused, so correcting is shown on HTML that was
there, not on an agent's own. The banner on the page was not met: these agents run no dev server.

**Still missed.** One Codex run without `AGENTS.md` wrote 62 rules of CSS over its components, and left the
warning (#732).

# Styles over the components, 2027-01-01

Whether an agent leaves the look to the theme (#732). *Before* is `main` at 68e58a5, which warns of a
stylesheet; *after* fails the build on styles over the components, by any of the ways `docs/UNMANAGED.md` lists.
The *before* runs of `status` and `jobs` are the *after* runs above, scored again with styles counted.

| brief | package | Claude | Codex |
|---|---|---|---|
| `status` | before | 1 of 3 violates | clean, clean, clean |
| | before, no `AGENTS.md` | 1 of 2 violates | 2 of 2 violate |
| | after | clean, clean | clean, clean |
| | after, no `AGENTS.md` | 4 of 4 clean | 4 of 4 clean |
| `styled` (has styles already) | before | violates | violates |
| | after | corrected, corrected, corrected | corrected, corrected, corrected |
| `jobs` | after | clean | clean |
| `intake` (held out) | after | clean, clean | clean, clean |

After: 24 runs, 18 clean, 6 corrected, none that violates, none with an exception or the check turned off.
`status` meets 11 of 11 needs in all 12 runs, `jobs` 16 and 17 of 18 (as before), `intake` 17 to 18 of 19, where
Codex met 14 and wrote 149 lines of CSS (#706).

Of the 10 `status` runs before, 4 violate, not the 1 reported above: a stylesheet (1), style rules on a
subclass (2), themes that say `padding` and `height` (1). All four style the strip of days, which the guide
now has as a `c:Grid`.

**What it does not show.** As with HTML, no agent writing a new app was refused; correcting is shown on styles
that were there. A theme of tokens for one part of a page is allowed, and one run uses it to narrow the
spacing of its strip.
