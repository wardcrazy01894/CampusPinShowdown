# Town dataset

`public/towns.json` is the game's only data file: every playable college town
with its school(s), state, difficulty tier and a pin. It is **generated** from a
hand-curated seed — never edit it by hand.

```
data/towns-seed.json  ──  npm run build-towns  ──▶  public/towns.json
 (curated: name, state,      (Nominatim geocode,        (sorted by id,
  schools, difficulty)        cached, validated,         4-dp coords)
                              cross-checked against
                              data/census-pins.json)
```

## Seed schema (`data/towns-seed.json`)

```jsonc
{
  "name": "Ann Arbor", // town name as shown to the player
  "stateCode": "MI", // USPS code; the full state name is derived
  "schools": ["University of Michigan"], // the clue; 1+ entries, most famous first
  "prompt": "University of Michigan", // OPTIONAL: which school the round asks about
  "difficulty": "easy", // easy | medium | hard
  "lat": 41.3915, // OPTIONAL manual pin (both or neither) —
  "lng": -73.956, //   overrides geocoding, marks source: "manual"
}
```

`(name, stateCode)` must be unique; the id is `slug(name)-<st>` (e.g.
`st-peter-mn`). The same town name in two states is fine (`athens-ga`,
`athens-oh`).

### Which school gets asked, and what a pairing means

- The round asks about **one** school (`promptSchool`, `src/lib/schools.ts`):
  the first listed whose name does not contain the town (Moorhead → Concordia
  College), else the first listed. `prompt` overrides that when the rule would
  pick a school far below the town's tier — Memphis would otherwise ask about
  Rhodes College, Jackson about Millsaps, San Antonio about Trinity. Set it on
  any big-city row whose flagship carries the city's name. `prompt` must be
  one of `schools`.
- **A school name that contains the town is accepted** (UT Austin, Hampton
  University, Grambling State). The town's _name_ is never the answer — its
  _location_ is, and the state stays hidden. Such rows are no easier to pin
  than their tier suggests, only to name.
- **A school pairs with the town it identifies with** — its mailing/athletics
  city — even when the campus sits in an adjoining suburb inside the 25 km
  perfect radius (Samford → Birmingham though it is in Homewood; Virginia State
  → Petersburg though it is in Ettrick; Alabama A&M → Huntsville though it is
  in Normal). The reveal reads "Home of …" in that spirit. A school whose
  identity is its own small town gets its own row (Prairie View, not Houston).
- School names are the current official ones, disambiguated where a bare name
  has two famous owners (`Lincoln University of Missouri`).

## Difficulty tiers

Hand-assigned, roughly by how nationally recognisable the town is — it drives the
daily `easy, easy, medium, medium, hard` plan (`docs/PLAN.md`).

| tier   | what goes here                                                                 | today |
| ------ | ------------------------------------------------------------------------------ | ----- |
| easy   | big schools most sports fans can place (Ann Arbor, Austin, Tuscaloosa…)        | 69    |
| medium | known names that are tough to place (Toledo, Davidson, Boise State, Dartmouth) | 87    |
| hard   | small / regional schools (Lehigh, Stetson, Colgate, Gambier, Vermillion…)      | 200   |

**356 towns** total, lower 48 only (the map is locked to `REGION.bounds`;
Alaska/Hawaii are a BACKLOG item). Big cities are in when a nationally known
campus is part of the city's identity — flagships (Austin, Minneapolis,
Seattle) and, since the prompt became the school, Atlanta (Georgia Tech),
Nashville (Vanderbilt), New Orleans (Tulane), Memphis, Tampa (USF). Cities
with no such anchor (Los Angeles, Chicago, Houston, Washington, Baltimore) are
left out on purpose. Coverage passes so far: HBCUs (Grambling, Prairie View,
Itta Bena, Langston…), the service academies (Annapolis, West Point, USAFA,
Coast Guard at New London, Merchant Marine at Kings Point) and D-III towns.
Alcorn State (Lorman, MS) is out because the Census has no place named
Lorman, so the cross-check below cannot guard it.

## Geocoding (`scripts/build-towns.mjs`)

- Queries OpenStreetMap **Nominatim** for `"<Town>, <State>, USA"` — free, no
  key. Usage policy honoured: one request per ~1.1 s and an identifying
  `User-Agent`. Responses are cached in `data/.nominatim-cache.json`
  (gitignored), so a rebuild only hits the network for **new** towns.
- The query asks for `featureType=settlement`, `limit=10`, `addressdetails=1`
  (jsonv2). `pickResult` keeps only hits whose `address.state` matches the
  seed **and** whose `addresstype` is a settlement kind, ranked
  **city > town > village > borough > municipality > hamlet > CDP > locality >
  suburb/quarter/neighbourhood**, then by Nominatim `importance`. Counties,
  states and districts are never accepted. This ordering is what stops a
  same-named neighbourhood (Claremont in Berkeley), hamlet (Ada by the Ohio
  River) or county (Hamilton, Gunnison, Kearney) from beating the real town —
  the PR #2 review found eleven such mis-pins under the old "prefer `place`
  over `boundary`, then importance" rule.
- **Independent cross-check:** every geocoded pin must lie within
  **10 km — or 1.5× the place's equivalent radius √(land area/π) for a
  sprawling city** (`censusToleranceKm`; Tucson ≈ 21 km) — of the same place's pin in
  `data/census-pins.json` — the US Census Bureau Gazetteer's internal point for
  that place (public domain). Otherwise `build-towns` fails and names the town.
  The committed `public/towns.json` is checked the same way in CI
  (`src/lib/towns.test.ts`), so a bad rebuild or hand edit can't reach `main`.
- The request has a 15 s timeout and one retry with backoff on network errors,
  HTTP 429 and 5xx. Cache keys carry a `QUERY_VERSION` prefix; bump it when the
  query parameters change so stale answers are never reused.
- A town with no qualifying hit, or a hit outside the lower 48, **fails the
  build** with its id listed. Fix it by adding a manual `lat`/`lng` to the seed
  entry (West Point, NY is the current example — it's a CDP/academy, not a
  settlement in OSM).
- Output coordinates are rounded to 4 dp (~11 m) and rows are sorted by id so a
  rebuild produces a minimal diff.
- Attribution: coordinates are **© OpenStreetMap contributors (ODbL)**; the
  file's `attribution` field carries this and the app footer renders it.

## Census pins (`data/census-pins.json`)

Built once per Gazetteer release by

```bash
node scripts/build-census-pins.mjs <path/to/2024_Gaz_place_national.txt>
```

(download: Census Bureau → Gazetteer Files → Places, national). It matches each
seed town to its Gazetteer place by state + name (handles "Athens-Clarke County
unified government", "Amherst Town city", "Boise City city", campus CDPs such
as "Haverford College CDP"), prefers an incorporated place over a CDP, and
fails loudly on a town with no row. Every seeded town has a pin today (356).
Add a town → add its Census pin by re-running this script.

## Guard test (`src/lib/towns.test.ts`)

Runs in CI against the committed file: envelope, full row shape, unique sorted
ids, every pin inside the region, minimum depth per tier (40/60/80), **every
pin within its size-aware Census tolerance (10 km floor)**, regression spot-checks for the eleven
pins the PR #2 review found wrong, and that every day of the first year selects
a full, five-different-states lineup.

## Adding a town

1. Append to `data/towns-seed.json` (keep the file grouped by tier).
2. Re-run `scripts/build-census-pins.mjs` so the new town has a Census pin
   (the build refuses a town without one).
3. `npm run build-towns` — only the new town is geocoded, and its pin is
   cross-checked. If it fails the 10 km check, add a manual `lat`/`lng`.
4. Update the counts in this file and the README; `npm test` must stay green.
5. Because selection is per-town-ranked (`docs/PLAN.md`), adding a town leaves
   existing days' lineups alone except where the new town out-ranks a pick.

## School facts (`public/schools.json`)

The "about this school" card shown after a guess (PLAN §Game loop) reads one
row per **prompt school** (`promptSchool`, above — one row per town today,
**N** rows). Like the towns, it is **generated** — never edit it by hand.

```
data/schools-seed.json  ──  npm run build-schools  ──▶  public/schools.json
 (hand-written: funFact,     (Wikipedia infobox +         (sorted by school,
  optional overrides)         Wikidata alumni, cached)     unknown fields omitted)
```

### Seed schema (`data/schools-seed.json`)

```jsonc
{
  "school": "University of Michigan", // must equal a town's prompt school
  "funFact": "The Big House is …", // required, 20–320 chars, 1–2 sentences, our own words
  "wikipedia": "Ripon College (Wisconsin)", // OPTIONAL: article title when search picks wrong
  "alumni": ["Name (role)", "…"], // OPTIONAL: replaces the Wikidata list
  "type": "Public", // OPTIONAL: when the infobox says both (Delaware: "private, state-assisted")
  "conference": "MAC", // OPTIONAL: when the infobox lists the wrong primary conference
  "division": "NCAA Division I FBS", // OPTIONAL: same, for the division
}
```

The build validates the seed first: every prompt school present exactly
once, no stray entries, every `funFact` in range. A missing fact fails the
build (in `--dry-run` it only warns, so the network passes can run before
the writing is done).

### What each row carries (`SchoolFacts`, `src/types.ts`)

| field                                                 | source                                                                                                                                                |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `funFact`                                             | seed (hand-written)                                                                                                                                   |
| `wikipedia`                                           | resolved article title (seed override → else top Wikipedia search hit)                                                                                |
| `type`, `founded`                                     | `Infobox university`: `type` → Public/Private, `established` → year                                                                                   |
| `undergrad`, `postgrad`, `students`, `enrollmentAsOf` | infobox `undergrad` / `postgrad`, or the total `students` when only that is given — first number, "(fall 2025)" term                                  |
| `mascot`, `nickname`                                  | infobox `mascot`, `athletics_nickname` / `nickname`                                                                                                   |
| `division`, `conference`                              | infobox `sporting_affiliations` "NCAA Division I FBS – Big 12" (or an `affiliations` line that names the NCAA/NAIA), first entry                      |
| `ranking`                                             | `Infobox US university ranking`: `USNWR_NU` → else `_LA` → `_RU` → `_RC` → `_REG` (one regional rank, list unnamed; the card says "#3 in its region") |
| `alumni`                                              | Wikidata: humans "educated at" (P69) the article's item, ranked by number of Wikipedia sitelinks, top 5 — a fame proxy, not an editorial list         |

Cleanup rules (all in `build-schools-lib.mjs`, unit-tested): the division is
_recognised_ (`NCAA Division I/II/III` ± `FBS`/`FCS`, `NAIA`…) rather than
copied; the conference is the first list item after it (or a
conference-named item just before it), 3–40 chars, with wikilinks resolved
so a bare link text that merely abbreviates the target reads in full
(`[[Sooner Athletic Conference|Sooner]]` → "Sooner Athletic Conference",
`[[Centennial Conference|CC]]` → "Centennial Conference", but `SEC`, `ACC`,
`WIAC` stay); the nickname is one short team name ("Bulldogs and Lady
Bulldogs" → "Bulldogs"); the mascot is at most two names without
parentheticals or "Live mascots:" labels, ≤ 60 chars; alumni roles lose
demonyms, ordinals, "who …" clauses, date ranges and "from <place>" tails,
are capped at 44 chars and are **dropped rather than truncated** when they
cannot be shortened cleanly (digits, dangling "of", unbalanced parentheses);
and a **blocklist** (`ALUMNI_BLOCKLIST` + `BLOCKED_ROLE` keywords: serial
killer, sex offender, spy, pornographic/adult film, "wife of" and other
purely relational descriptions…) keeps people a school would not want
beside its name off the card, however many Wikipedias cover them. Everything but `school`, `wikipedia` and `funFact` is optional; the card
omits what is missing. Coverage today: **COVERAGE**. The ranking edition
(`rankingEdition`, 2026) is a constant in the build script — bump it when
Wikipedia's ranking template moves to a new U.S. News edition.

### Fetching (`scripts/build-schools.mjs`)

- English Wikipedia API (`action=query`, revisions + pageprops, following
  redirects) with the same identifying `User-Agent` as the geocoder, ~150 ms
  between calls. Titles are resolved with `list=search`; the dry run prints
  every `name → title` and flags the ones that differ (`← CHECK`) — review
  them and pin a `wikipedia` override where search picked a city, a
  disambiguation page or the wrong school.
- Wikidata SPARQL for alumni, ~1 s between queries. The public endpoint times
  out on schools with tens of thousands of alumni items, so the query is
  retried with a higher sitelinks floor (25 → 60 → 120) and gives up to an
  empty list (warned, not fatal); a thin result (< 3 names) is retried with
  lower floors (8 → 3) so small colleges still get their best-known alumni.
- Everything is cached in `data/.wikipedia-cache.json` (gitignored); delete
  a key (`search|…`, `article|…`, `alumni|Q…`) to refresh it. A full cold run
  takes ~25 minutes, almost all of it SPARQL.
- Wikitext parsing (`build-schools-lib.mjs`, unit-tested): brace-matched
  template extraction, top-level parameter split, and a small `plain()` that
  strips refs/links/comments and renders list/date templates. Anything it
  cannot read is left undefined.
- Licensing: Wikipedia text is CC BY-SA 4.0 and Wikidata is CC0; the card
  links the article (the school search's spoiler-free preview links the
  licence instead — the article opens on the town), and the file's
  `attribution` string says so. Fun facts
  are ours.

### Guard test (`src/lib/schoolsFile.test.ts`)

Envelope, exactly one sorted row per prompt school, fun-fact length,
plausible numbers (founded 1600–2026, undergrad 100–200k, rank 1–500 on a known list), division/conference/nickname/mascot shape and length, alumni role length and no blocklisted names, no leftover wikitext markup, and minimum coverage per field
(an enrollment figure > 95 %, undergrad > 75 %, division > 90 %, founded > 95 %, alumni > 80 %, mascot > 70 %) so
a parser regression cannot ship a card full of blanks.

**Hand-kept alumni lists.** A seed `alumni` override wins over Wikidata on
every rebuild. The University of Michigan's list is one of these on purpose:
it puts "Spicy Al (all around great guy)" first, at the owner's request
(issue #50), followed by the top four Wikidata names at the time. A test in
`src/lib/schoolsFile.test.ts` keeps him first in both the seed and
`public/schools.json`.

### Adding a school

Adding a town (above) adds a prompt school; the guard test and the build
then fail until `data/schools-seed.json` has its entry. Write the fun fact,
run `npm run build-schools -- --dry-run` to check the article match, add a
`wikipedia` override if needed, then `npm run build-schools`. Changing a
town's `prompt` or `schools` can change its prompt school — same drill.

## State outlines (`src/data/us-states.json`)

Not a town dataset, but data all the same: the Census Bureau's 1:20m
cartographic state boundaries (2010, public domain), simplified to ~1 km with
Douglas–Peucker, coordinates rounded to 3 dp, Alaska/Hawaii/Puerto Rico
dropped — 49 features, ~120 KB, bundled with the app. Drawn over the night
imagery by `src/lib/states.ts`. A guard test (`src/lib/states.test.ts`) pins
the feature set, that every vertex lies inside the play region, and the size.
