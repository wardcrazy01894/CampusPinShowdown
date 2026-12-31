# Operations runbook

How the **live** site is hosted, deployed, and operated. (Architecture is in
[`PLAN.md`](PLAN.md); the dataset in [`DATA.md`](DATA.md).)

## Live site

- **URL:** <https://campuspinshowdown.com/> (the old project-page URL
  <https://wardcrazy01894.github.io/CampusPinShowdown/> redirects there)
- **Host:** GitHub Pages, Source = **GitHub Actions** (`build_type: workflow`),
  served at the custom domain's apex — hence `base: '/'` in
  `vite.config.ts`. Every runtime fetch (`towns.json`, `version.json`) is
  base-relative, so the asset/fetch side of a custom-domain move is a one-line
  `base` change (the full checklist is below).
- **First-run gotcha (2026-10-29):** `actions/configure-pages` with
  `enablement: true` could **not** create the Pages site on this repo —
  `Create Pages site failed: Resource not accessible by integration` (the
  workflow `GITHUB_TOKEN` lacks the admin scope the create call needs here,
  unlike KnowYourCity where it worked). Fixed once by enabling Pages via the
  API as the owner, then re-running the failed job:

  ```bash
  gh api -X POST repos/wardcrazy01894/CampusPinShowdown/pages -f build_type=workflow
  gh run rerun <run-id> --failed
  ```

  Pages stays enabled after that; the `enablement: true` is harmless on later
  runs (it finds the existing site).

## Share image (Open Graph)

`public/og-image.png` (1200×630) is what Slack/iMessage/X unfurl. Its source is
`scripts/og-image/index.html`; after a branding change run `npm run og-image`
(headless Chrome screenshot, `scripts/og-image.mjs`; `CHROME=` overrides the
binary) and commit the PNG. The `og:image`/`twitter:image` URLs in `index.html`
are absolute — update them with the custom domain (checklist below).

## Deploy

- **Automatic:** every push to `main` runs `.github/workflows/deploy.yml`
  (test/lint/format gate → `npm run build` → upload Pages artifact → deploy).
  A couple of minutes; the live URL updates when the `deploy` run goes green.
- **Manual re-run:** Actions tab → **deploy** → **Run workflow**
  (`workflow_dispatch`). Needed after changing a repo Variable — Variables
  only take effect on the **next build**.
- **Rollback:** revert the offending PR on `main` (auto-redeploys), or
  Settings → Pages → **Unpublish site** to pull it entirely.
- `deploy.yml` is **not** a required status check, so a failed deploy never
  blocks merges; it just means the last publish didn't happen. Check Actions.
- **Stale tabs:** the client polls `version.json` (emitted next to the bundle)
  on focus and every 5 min and reloads itself when the hash changes — unless
  the player is mid-round or parked on a past day's results (see
  `src/lib/version.ts`). No service worker, so a reload is all it takes.

## Custom domain — `campuspinshowdown.com` (Cloudflare Registrar)

Registered at **Cloudflare Registrar** (at-cost .com, auto-renew ON). DNS is
the Cloudflare zone for the domain, **DNS-only (grey cloud), not proxied**, so
GitHub can issue and renew the Pages certificate:

| Type  | Name  | Content                                                                    |
| ----- | ----- | -------------------------------------------------------------------------- |
| A     | `@`   | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` |
| CNAME | `www` | `wardcrazy01894.github.io`                                                 |

Repo side: `public/CNAME` = `campuspinshowdown.com` (ships in every artifact),
GitHub Settings → Pages → Custom domain = the apex with **Enforce HTTPS** on,
`base: '/'` in `vite.config.ts`, absolute URLs in `index.html` (canonical,
`og:url`, `og:image`, `twitter:image`, JSON-LD) and README, the dev URL in
`CLAUDE.md`, and the new origins in the worker's `ALLOWED_ORIGIN` (then
`npm run worker:deploy`). `REPO_URL` in `src/lib/report.ts` is the GitHub repo
and did not change. Known consequence: `localStorage` (streaks/history) does
not carry across origins — players who used the github.io URL start fresh.

To move again: repeat the list above for the new name, keep the old origin in
`ALLOWED_ORIGIN` for a while, and set the old domain to redirect.

## Client configuration — repo **Variables**

The site is a static bundle, so all its config is **public** (ships in the JS)
and is injected at build time from repo **Variables** (Settings → Secrets and
variables → Actions → **Variables**), never Secrets:

| Variable                    | Current value                    | Purpose                                                                                              |
| --------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `VITE_CF_BEACON_TOKEN`      | _(unset)_                        | Cloudflare Web Analytics beacon — cookieless page views                                              |
| `VITE_LEADERBOARD_ENDPOINT` | the `cps-leaderboard` worker URL | daily leaderboard, server streak and accounts; **unset → the leaderboard and account UI are hidden** |
| `VITE_BUG_ENDPOINT`         | the `cps-bug` worker URL         | in-app bug reports → GitHub issues; **unset → the form opens a prefilled issue page instead**        |
| `VITE_TURNSTILE_SITEKEY`    | _(unset)_                        | optional Turnstile bot check on the bug form; pair with the worker secret `TURNSTILE_SECRET`         |

Nothing else. Map tiles (NASA GIBS) and geocoding (Nominatim, build-time only)
need no key.

## Leaderboard worker (`cps-leaderboard`)

The game's only backend, and it is optional. A Cloudflare Worker
(`worker/leaderboard.mjs`, config `worker/wrangler.toml`) with its own D1
database (`cps-leaderboard`) stores keep-max daily scores, per-player streaks
and the optional accounts (username, display name, password hash, sessions);
the full design is in `docs/PLAN.md` §Leaderboard and §Accounts, and the
request shapes in `worker/README.md`. Its own worker, database and rate-limit
namespace — nothing is shared with KnowYourCity's `kyc-leaderboard`.

> ⚠️ **Unlike the web app, the worker does NOT auto-deploy.** `deploy.yml`
> only ships the static site. Worker code **and D1 migrations** are applied by
> hand with Wrangler (logged in to the Cloudflare account) — a change merged to
> `main` is **not** live until you run the commands below. There is no CI
> signal if you forget.

```bash
npm run worker:migrate   # FIRST: apply worker/migrations/*.sql to the REMOTE D1 (idempotent)
npm run worker:deploy    # THEN: wrangler deploy -c worker/wrangler.toml
```

Always migrate **before** deploying code that uses a new table: until a
migration is applied, the new code's queries against it fail (they are
best-effort and logged — e.g. `leaderboard lazy prune failed: no such table:
meta` — but nothing gets pruned). `wrangler d1 migrations apply` records what
it has applied in `d1_migrations`, so only new files run.

### D1 read budget

D1 bills **rows read**, and the Workers Free plan allows **5,000,000 a day
(resets 00:00 UTC) across the whole Cloudflare account** — every game's
database shares it. Past the cap, D1 queries fail until the reset: here the
board and standings vanish (the game itself still plays), and the other
games' backends fail with it.

On 2026-12-30 (~800 players) this worker read ~6M rows in 24 h, because every
board read and every submit re-read the whole day's scores. Since then:

- **rank and field size come from running counts** (`day_best`, `day_hist`,
  migration 0006), kept exact by triggers on `scores`: a submit and a board
  read each look at two keyed rows, however many people have played;
- the board's top-100 **list** comes from a snapshot row (`board_cache`,
  migration 0005), rebuilt at most once every ten minutes per day
  (`SNAPSHOT_TTL_MS`) and when a submit makes the list;
- an account's `/me` read finds its rows by key;
- tests pin the query plans and check the counts against the rows through
  every kind of write (`worker/leaderboard-db.test.mjs`).

What a finished game costs now does not depend on how many have played:
roughly 20 rows read (the submit, the triggers' keyed lookups, the board
read) and about 8 rows written. What still grows with the day's player count
N:

| What               | Rows read each time                                                             | When                                        |
| ------------------ | ------------------------------------------------------------------------------- | ------------------------------------------- |
| list rebuild       | about N                                                                         | at most every 10 min, + each top-100 submit |
| sign-in / register | the whole `scores` table, twice (`foldIntoAccount` has no index on `client_id`) | each sign-in                                |

A day's list rebuilds come to about 170 × N rows (144 timed rebuilds at an
average of N/2, plus about 100 rows per submit for the ones that make the
list), so a day costs on the order of 200 rows per player: 0.16M at 800
players, 2M at 10,000 — against 6M at 800 before any of this. On the Free
plan the limit that bites first is then **rows written** (100,000 a day, so
roughly 12,000 finished games) and worker requests (100,000 a day), not rows
read.

**Migration 0006 creates triggers — check it took before deploying.** D1's
remote migration path splits statements itself and has mishandled trigger
bodies; the file is written the way that path needs (a test pins it), but
only the real apply proves it. After `npm run worker:migrate`, this must
return `3, 0, 0, 0, 0` (triggers present; every player's best recorded; none
stale; no day count missing or wrong; none extra):

```bash
npx wrangler d1 execute cps-leaderboard --remote -c worker/wrangler.toml --command \
  "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'scores_counts_%') AS triggers, (SELECT COUNT(*) FROM (SELECT board, date, client_id, MAX(score) FROM scores GROUP BY 1,2,3 EXCEPT SELECT board, date, client_id, score FROM day_best)) AS missing, (SELECT COUNT(*) FROM (SELECT board, date, client_id, score FROM day_best EXCEPT SELECT board, date, client_id, MAX(score) FROM scores GROUP BY 1,2,3)) AS stale, (SELECT COUNT(*) FROM (SELECT board, date, 's' || score, COUNT(*) FROM day_best GROUP BY 1,2,3 EXCEPT SELECT h.board, h.date, j.key, j.value FROM day_hist h, json_each(h.counts) j)) AS hist_wrong, (SELECT COUNT(*) FROM (SELECT h.board, h.date, j.key, j.value FROM day_hist h, json_each(h.counts) j WHERE j.value <> 0 EXCEPT SELECT board, date, 's' || score, COUNT(*) FROM day_best GROUP BY 1,2,3)) AS hist_extra"
```

If the apply fails with `incomplete input`, do NOT deploy (the current
worker keeps working — it does not use these tables). Apply the file through
the import path instead, `npx wrangler d1 execute cps-leaderboard --remote
-c worker/wrangler.toml --file worker/migrations/0006_running_counts.sql`,
record it so the next `migrations apply` does not retry it — `INSERT INTO
d1_migrations (name) VALUES ('0006_running_counts.sql')` — and run the check
again. Deploying the worker WITHOUT the migration breaks every submit and
board read (they read `day_hist`). To undo the migration, drop the three
triggers BEFORE the tables: with the triggers left behind every new result
fails.

If the counts are ever doubted (the check above returns anything else), run
the file again — it rebuilds both tables from `scores` without ever emptying
either, so the board is never worse than it was while it runs, and results
submitted meanwhile are still counted (the triggers are created before the backfill,
which uses `INSERT OR REPLACE`). `migrations apply` will not
re-run an applied file, so use `npx wrangler d1 execute cps-leaderboard
--remote -c worker/wrangler.toml --file
worker/migrations/0006_running_counts.sql` (wrangler warns that the database
is unavailable while a file import runs — a few seconds at this size).

Costs the table above leaves out, all small: the daily prune now fires the
delete trigger per pruned score (about ten rows read and three written for
each), and a sign-in that folds a device into an account fires them for each
row it moves.

To see what is spending the budget:

```bash
npx wrangler d1 insights cps-leaderboard --timePeriod 1d --sort-type sum \
  --sort-by reads --limit 12 --json -c worker/wrangler.toml
```

Look at `totalRowsRead` and `avgRowsRead` per query. A query whose average
grows with the day's player count is the one to fix.

**Deploying a change that needs a new table:** if the migration cannot run
(for example the cap is already hit), do not deploy — the board read fails
without `board_cache`.

First-time setup (`wrangler d1 create cps-leaderboard` → paste the
`database_id` into the toml → migrate → deploy → set the Variable above → re-run
the deploy workflow) is in `worker/README.md`. `TURNSTILE_SECRET` is optional and
should stay unset until the client has an invisible Turnstile execute.

**Accounts (migration `0004_accounts.sql`, `LOGIN_LIMITER`).** Shipping
accounts is the same two commands, in that order: the migration adds the
`accounts` and `sessions` tables and `scores.rounds`, and the new worker code
reads `rounds` on every submit — deploy the code first and every submit 503s
until you migrate. The migration is additive, so applying it before the code
is safe. The site may be merged before or after: against an older worker the
account dialog says "Accounts aren't switched on yet" and everything else
works. `LOGIN_LIMITER` is a second `[[ratelimits]]` block in the toml (5/min;
no account resource needed); `/register` and `/login` answer 503 `accounts
disabled` without it. Admin by hand, e.g. rename an offensive display name or
remove an account (its board rows are keyed `acct:<id>`):

```bash
wrangler d1 execute cps-leaderboard --remote -c worker/wrangler.toml --command "SELECT id, username, name, created_at FROM accounts ORDER BY id DESC LIMIT 20"
wrangler d1 execute cps-leaderboard --remote -c worker/wrangler.toml --command "UPDATE accounts SET name = 'Player' WHERE id = 12"
# Remove account 12 entirely:
wrangler d1 execute cps-leaderboard --remote -c worker/wrangler.toml --command "DELETE FROM sessions WHERE account_id = 12; DELETE FROM scores WHERE client_id = 'acct:12'; DELETE FROM streaks WHERE client_id = 'acct:12'; DELETE FROM accounts WHERE id = 12"
```

**Forgotten password.** There is no self-service reset (accounts have no
email), but you know every player, so you reset it for them:

```bash
npm run account:reset-password -- their_username          # production
npm run account:reset-password -- their_username --local  # local dev D1
```

It checks the account exists, sets a random temporary password (printed
once, like `k7mq-x2hd-9pwe`), and signs the account out on every device.
Streak, scores and display name are untouched. Send the password to the
player privately; they sign in with it and choose their own under 👤 →
**Change password**. It runs `wrangler d1 execute` with your Cloudflare login
(`wrangler login`), so only you can do it — nothing in the game or the worker
exposes a reset. Do **not** delete the account to "reset" it: that removes
its streak and scores on the server.

**Cron limit:** the account's Workers Free plan allows **5 cron triggers per
account** and they were all taken, so this worker has no `[triggers]` block
(the deploy failed on the schedules API until it was removed). Retention runs
lazily from submits instead (`pruneIfDue`, once per UTC day). To use a real
cron, free a slot on another worker or upgrade to Workers Paid, then restore
the block in `worker/wrangler.toml` and `npm run worker:deploy`.

**Runbook:** a 503 from the worker on every submit = D1 outage or a missing
migration — `wrangler tail -c worker/wrangler.toml` shows the logged
`leaderboard submit failed` / `streak update failed` lines. A 403 on the live
site = `ALLOWED_ORIGIN` in the toml doesn't include the site origin (update it
when the custom domain lands, then `npm run worker:deploy`). Inspect rows with
`wrangler d1 execute cps-leaderboard --remote -c worker/wrangler.toml --command "SELECT date, COUNT(*) FROM scores GROUP BY date"`.

## Repo protection

`main` is PR-only: required checks `build / typecheck / lint`, `test`,
`secret scan`; strict (branch up to date); conversation resolution required;
rules apply to admins; no force-push/deletion; squash merge is the convention
(merge-commit and rebase merging are technically still enabled); delete branch
on merge. Re-apply or audit with `bash scripts/protect-main.sh`. Dependabot alerts
and automated security fixes are enabled.

## Dependency updates

Dependabot (`.github/dependabot.yml`) opens **one grouped PR per ecosystem
per week** for minor+patch bumps (npm, GitHub Actions) and **one PR per major**.
Every Dependabot PR runs the same required checks and gets the same adversarial
review as any other change — green CI is necessary, not sufficient. Watch for
0.x packages riding the grouped PR (semver-minor there can be breaking).
TypeScript majors are ignored until typescript-eslint supports TS 7.

## Bug worker (`cps-bug`)

A second Worker (`worker/bug-report.mjs`, config `worker/wrangler.bug.toml`)
receives the in-app bug form and files a GitHub issue with a token kept
server-side. Same by-hand deploy rule as the leaderboard worker.

**One-time setup:**

1. Create a **fine-grained personal access token** on GitHub (Settings →
   Developer settings → Fine-grained tokens): repository access = only
   `CampusPinShowdown`, permission **Issues: Read and write**, an expiry you
   will remember to renew.
2. `wrangler secret put GH_TOKEN -c worker/wrangler.bug.toml` (paste it).
3. `npm run bug:deploy` → prints `https://cps-bug.<account>.workers.dev`.
4. Set the repo Variable `VITE_BUG_ENDPOINT` to that URL and re-run the deploy
   workflow.

**Runbook:** every report failing with "couldn't send" = check
`wrangler tail -c worker/wrangler.bug.toml` for `github issue create failed`
(status 401 = expired/revoked PAT → mint a new one and `secret put` again;
403 = the PAT lacks Issues write or targets the wrong repo). Issues arrive
labelled `bug` + `from-app`; triage them like any other. If spam appears, add
Turnstile (`TURNSTILE_SECRET` on the worker + `VITE_TURNSTILE_SITEKEY` on the
site, hostname allowlisted in the Turnstile widget).

## Monitoring & bug reports

- The site has no backend; the optional leaderboard worker is best-effort
  (every failure path hides the line, never breaks the game). The Actions tab
  shows deploy health; `wrangler tail` shows the worker's logs.
- Players report bugs via the in-app **🐛 report a bug** form → a GitHub
  issue filed by the bug worker (message, puzzle date, URL, browser, and the
  session log buffer unless they untick it). Without `VITE_BUG_ENDPOINT` the
  form opens a prefilled issue page instead.
- Town/pin corrections: edit `data/towns-seed.json`, `npm run build-towns`,
  PR. Per-town ranking means a fix only changes the days that town was picked.
