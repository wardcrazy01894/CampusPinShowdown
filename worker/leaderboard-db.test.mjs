import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeEach } from 'vitest'
import { freshDb } from './d1-test-helper.mjs'
import {
  upsertAndRank,
  topScores,
  TOP_SCORES_SQL,
  boardSnapshot,
  boardView,
  dayCounts,
  parseCounts,
  dropSnapshotIfListed,
  SNAPSHOT_TTL_MS,
  STANDING_SQL,
  updateStreak,
  pruneOldScores,
  pruneIfDue,
} from './leaderboard-lib.mjs'
import { PROGRESS_DAYS_SQL } from './accounts-lib.mjs'

/**
 * SQL-level tests against a REAL SQLite with the REAL migrations, so the query
 * SEMANTICS (what counts as a competitor, what `total` means) are pinned —
 * the handler tests stub D1 entirely.
 */

let db
beforeEach(() => {
  db = freshDb()
})

const NOW = 1_760_000_000_000
const DAY = '2026-10-29'
const submit = (clientId, score, lineup, date = DAY) =>
  upsertAndRank(db, { board: 'usa', date, clientId, score, lineup }, NOW)
/** A bare score row, for a database from before the running counts. */
const upsertExact = (clientId, score, lineup, date = DAY) =>
  db
    .prepare(
      `INSERT INTO scores (board, date, client_id, lineup, score, created_at, updated_at)
       VALUES ('usa', ?1, ?2, ?3, ?4, ?5, ?5)`,
    )
    .bind(date, clientId, lineup, score, NOW)
    .run()

describe('replay-aware standing (one human = one competitor)', () => {
  it('a replayer does not inflate the field: total counts devices, not rows', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-B', 300, 'aaaa')
    await submit('device-A', 350, 'bbbb') // changed set, own row
    const b = await submit('device-B', 300, 'aaaa')
    expect(b.total).toBe(2)
    expect(b.rank).toBe(2)
  })

  it("rank reflects the device's BEST entry of the day", async () => {
    await submit('device-B', 300, 'aaaa')
    await submit('device-A', 400, 'aaaa')
    const a = await submit('device-A', 350, 'bbbb')
    expect(a).toEqual({ rank: 1, total: 2, best: 400 })
  })

  it('keep-max per lineup (a reload cannot lower a stored score)', async () => {
    await submit('device-A', 400, 'aaaa')
    const again = await submit('device-A', 380, 'aaaa')
    expect(again.rank).toBe(1)
    expect((await topScores(db, 'usa', DAY)).scores).toEqual([400])
  })

  it('ties across devices share a rank (strictly-greater counting)', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-B', 400, 'aaaa')
    const c = await submit('device-C', 300, 'aaaa')
    expect(c).toEqual({ rank: 3, total: 3, best: 300 })
  })

  it('days are independent', async () => {
    await submit('device-A', 500, 'aaaa', '2026-10-28')
    const b = await submit('device-B', 100, 'bbbb', '2026-10-29')
    expect(b).toEqual({ rank: 1, total: 1, best: 100 })
  })
})

describe('the submit also reports the player’s BEST for the day (issue #76)', () => {
  it('is the highest score the server holds for that player, not the one just sent', async () => {
    expect(await submit('acct:7', 450, 'aaaa')).toMatchObject({ best: 450 })
    // A second device of the same account finishes lower: still 450, and the
    // rank is the 450's.
    await submit('device-B', 300, 'aaaa')
    expect(await submit('acct:7', 200, 'bbbb')).toEqual({
      rank: 1,
      total: 2,
      best: 450,
    })
  })
})

describe('topScores rank of a score (fresh standing below the top-N window)', () => {
  it('counts players whose BEST beats the score, even past the row limit', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-A', 350, 'bbbb') // same player, lower replay: one competitor
    await submit('device-B', 380, 'aaaa')
    await submit('device-C', 300, 'aaaa')
    await submit('device-D', 300, 'aaaa')
    // limit 1: the 300s are far outside the returned window.
    const b = await topScores(db, 'usa', DAY, 1, 300)
    expect(b.scores).toEqual([400])
    expect(b.rank).toBe(3) // ties share a rank
    expect((await topScores(db, 'usa', DAY, 1, 360)).rank).toBe(3)
    expect((await topScores(db, 'usa', DAY, 1, 500)).rank).toBe(1)
    expect((await topScores(db, 'usa', DAY, 1, 0)).rank).toBe(5)
  })

  it('an empty day ranks any score 1st of 0, and the total stays per player', async () => {
    expect(await topScores(db, 'usa', DAY, 1, 300)).toMatchObject({
      rank: 1,
      total: 0,
    })
    await submit('device-A', 400, 'aaaa')
    await submit('device-A', 350, 'bbbb')
    await submit('device-B', 380, 'aaaa')
    expect((await topScores(db, 'usa', DAY, 1, 300)).total).toBe(2)
  })

  it('sends no rank when no score is asked about', async () => {
    await submit('device-A', 400, 'aaaa')
    expect('rank' in (await topScores(db, 'usa', DAY))).toBe(false)
  })
})

describe('topScores guesses (what each player pinned)', () => {
  const R = (pts) => JSON.stringify(pts.map((p, i) => [40 + i, -90 - i, p, 0]))
  const submitR = (clientId, score, lineup, rounds) =>
    upsertAndRank(
      db,
      { board: 'usa', date: DAY, clientId, score, lineup, rounds },
      NOW,
    )

  it('carries the rounds and lineup of each player’s BEST row, paired with its score', async () => {
    const best = R([100, 100, 100, 50, 50])
    await submitR('device-A', 350, 'bbbb', R([100, 100, 50, 50, 50])) // lower replay
    await submitR('device-A', 400, 'aaaa', best)
    await submitR('device-B', 300, 'aaaa', null) // predates stored rounds
    const b = await topScores(db, 'usa', DAY)
    expect(b.scores).toEqual([400, 300])
    expect(b.lineups).toEqual(['aaaa', 'aaaa'])
    expect(b.rounds).toEqual([JSON.parse(best), null])
  })

  it('a best row with no rounds stays empty even if a lower replay has some', async () => {
    await submitR('device-A', 400, 'aaaa', null)
    await submitR('device-A', 350, 'bbbb', R([100, 100, 50, 50, 50]))
    const b = await topScores(db, 'usa', DAY)
    expect([b.scores, b.lineups, b.rounds]).toEqual([[400], ['aaaa'], [null]])
  })

  it('two lineups tied on score: the lineup and the rounds come from one row', async () => {
    const first = R([100, 100, 100, 50, 50])
    await upsertAndRank(
      db,
      {
        board: 'usa',
        date: DAY,
        clientId: 'device-A',
        score: 400,
        lineup: 'bbbb',
        rounds: first,
      },
      NOW,
    )
    await upsertAndRank(
      db,
      {
        board: 'usa',
        date: DAY,
        clientId: 'device-A',
        score: 400,
        lineup: 'aaaa',
        rounds: R([50, 50, 100, 100, 100]),
      },
      NOW + 1,
    )
    const b = await topScores(db, 'usa', DAY)
    expect([b.lineups, b.rounds]).toEqual([['bbbb'], [JSON.parse(first)]]) // earlier wins
  })

  it('the read looks every per-player value up BY KEY (D1 bills rows read)', () => {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + TOP_SCORES_SQL)
      .bind('usa', DAY, 100)
      .all()
      .results.map((r) => r.detail)
    // One pass over the day's rows to group them…
    expect(plan).toContain(
      'SEARCH s USING INDEX sqlite_autoindex_scores_1 (board=? AND date=?)',
    )
    // …then keyed lookups only. In particular the best-row lookup must use
    // the primary key down to client_id, NOT idx_scores_rank (which walks
    // the whole day's scores once per player).
    expect(plan).toContain(
      'SEARCH b USING INDEX sqlite_autoindex_scores_1 (board=? AND date=? AND client_id=?)',
    )
    expect(plan).toContain('SEARCH a USING INTEGER PRIMARY KEY (rowid=?)')
    expect(plan).toContain(
      'SEARCH st USING INDEX sqlite_autoindex_streaks_1 (board=? AND client_id=?)',
    )
    // The only SCAN is over `top` itself (at most the row limit).
    expect(plan.filter((d) => d.startsWith('SCAN'))).toEqual(['SCAN t'])
    expect(plan.join('\n')).not.toContain('idx_scores_rank')
  })

  it('a stored value that is not a list of rounds comes back as null', async () => {
    await submitR('device-A', 400, 'aaaa', '{"oops":1}')
    await submitR('device-B', 300, 'aaaa', 'not json')
    expect((await topScores(db, 'usa', DAY)).rounds).toEqual([null, null])
  })
})

describe('topScores board (deduped to per-device best)', () => {
  it('shows one row per device — the best — and a device-count total', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-A', 350, 'bbbb')
    await submit('device-B', 300, 'aaaa')
    expect(await topScores(db, 'usa', DAY)).toEqual({
      scores: [400, 300],
      names: ['', ''],
      streaks: [0, 0],
      lineups: ['aaaa', 'aaaa'],
      rounds: [null, null],
      total: 2,
    })
  })

  it("carries each player's current streak, only on the latest day they played", async () => {
    const streak = (clientId, date) =>
      updateStreak(db, { board: 'usa', clientId, date }, NOW)
    // A: played yesterday and today → 2 today. B: today only → 1.
    // C: on today's board but its streak row has moved on to tomorrow → 0
    // (streak history is not kept). D: a score but no streak row → 0.
    await submit('device-A', 400, 'aaaa')
    await streak('device-A', '2026-10-28')
    await streak('device-A', DAY)
    await submit('device-B', 300, 'aaaa')
    await streak('device-B', DAY)
    await submit('device-C', 200, 'aaaa')
    await streak('device-C', DAY)
    await streak('device-C', '2026-10-30')
    await submit('device-D', 100, 'aaaa')
    // A replay row must not duplicate or change the player's streak.
    await submit('device-A', 350, 'bbbb')
    expect(await topScores(db, 'usa', DAY)).toMatchObject({
      scores: [400, 300, 200, 100],
      names: ['', '', '', ''],
      streaks: [2, 1, 0, 0],
      total: 4,
    })
  })

  it('caps the returned rows at the limit but totals the whole field', async () => {
    for (let i = 0; i < 5; i++) await submit(`device-${i}`, 100 + i, 'aaaa')
    expect(await topScores(db, 'usa', DAY, 3)).toMatchObject({
      scores: [104, 103, 102],
      names: ['', '', ''],
      streaks: [0, 0, 0],
      total: 5,
    })
  })
})

describe('boardSnapshot (one row per read instead of the whole day)', () => {
  const T0 = NOW
  const view = async (now, score) =>
    boardView(
      await boardSnapshot(db, 'usa', DAY, now),
      await dayCounts(db, 'usa', DAY),
      score,
    )

  it('serves the same board as an exact read, with the rank of a score', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-A', 350, 'bbbb') // one competitor
    await submit('device-B', 380, 'aaaa')
    await submit('device-C', 300, 'aaaa')
    expect(await view(T0)).toEqual(await topScores(db, 'usa', DAY))
    expect(await view(T0, 300)).toEqual(
      await topScores(db, 'usa', DAY, 100, 300),
    )
    expect((await view(T0, 390)).rank).toBe(2)
    expect((await view(T0, 0)).rank).toBe(4)
    expect('rank' in (await view(T0))).toBe(false)
  })

  it('the LIST is reused within the TTL and rebuilt after it; the counts are always live', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-B', 300, 'aaaa')
    const full = async (now) => {
      const snap = await boardSnapshot(db, 'usa', DAY, now, 2)
      return boardView(snap, await dayCounts(db, 'usa', DAY), 100)
    }
    expect(await full(T0)).toMatchObject({ total: 2, scores: [400, 300] })
    await submit('device-C', 200, 'aaaa') // below the full list: no drop
    await dropSnapshotIfListed(db, 'usa', DAY, 200)
    // Still the stored list (no re-read of the day's scores)…
    const stale = await full(T0 + SNAPSHOT_TTL_MS - 1)
    expect(stale.scores).toEqual([400, 300])
    // …but the field size and the rank are exact right away.
    expect(stale).toMatchObject({ total: 3, rank: 4 })
    await submit('device-D', 350, 'aaaa')
    expect((await full(T0 + SNAPSHOT_TTL_MS)).scores).toEqual([400, 350])
  })

  it('a fresh snapshot is ONE row read: nothing but the cache row is queried', async () => {
    await submit('device-A', 400, 'aaaa')
    await boardSnapshot(db, 'usa', DAY, T0)
    const seen = []
    const spy = {
      prepare: (sql) => {
        seen.push(sql)
        return db.prepare(sql)
      },
      batch: (stmts) => db.batch(stmts),
    }
    await boardSnapshot(spy, 'usa', DAY, T0 + 1)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatch(/FROM board_cache/)
  })

  it('days and an empty day are independent', async () => {
    await submit('device-A', 400, 'aaaa')
    expect((await view(T0)).total).toBe(1)
    const empty = boardView(
      await boardSnapshot(db, 'usa', '2026-10-30', T0),
      await dayCounts(db, 'usa', '2026-10-30'),
      250,
    )
    expect(empty).toMatchObject({ total: 0, scores: [], rank: 1 })
  })

  it('an unreadable stored snapshot is rebuilt, not served', async () => {
    await submit('device-A', 400, 'aaaa')
    await db
      .prepare(
        `INSERT INTO board_cache (board, date, updated_at, floor, payload)
         VALUES ('usa', ?1, ?2, -1, 'not json')`,
      )
      .bind(DAY, T0)
      .run()
    expect((await view(T0 + 1)).scores).toEqual([400])
  })

  describe('dropSnapshotIfListed (a player who makes the list sees it at once)', () => {
    it('while the list is not full, any submit drops the snapshot', async () => {
      await submit('device-A', 400, 'aaaa')
      await boardSnapshot(db, 'usa', DAY, T0)
      await submit('device-B', 10, 'aaaa')
      await dropSnapshotIfListed(db, 'usa', DAY, 10)
      expect((await view(T0 + 1)).scores).toEqual([400, 10])
    })

    it('with a full list, only a score that beats its lowest entry does', async () => {
      await submit('device-A', 400, 'aaaa')
      await submit('device-B', 300, 'aaaa')
      const full = async (now) =>
        boardView(await boardSnapshot(db, 'usa', DAY, now, 2), {}).scores
      expect(await full(T0)).toEqual([400, 300])
      await submit('device-C', 300, 'aaaa') // ties the floor: listed after B
      await dropSnapshotIfListed(db, 'usa', DAY, 300)
      expect(await full(T0 + 1)).toEqual([400, 300]) // snapshot kept
      await submit('device-D', 350, 'aaaa')
      await dropSnapshotIfListed(db, 'usa', DAY, 350)
      expect(await full(T0 + 2)).toEqual([400, 350])
    })
  })

  it('the retention prune removes old snapshots with their scores', async () => {
    await submit('device-A', 400, 'aaaa', '2026-07-01')
    await boardSnapshot(db, 'usa', '2026-07-01', T0)
    await submit('device-A', 400, 'aaaa')
    await boardSnapshot(db, 'usa', DAY, T0)
    await pruneOldScores(db, '2026-08-01')
    const left = db.prepare('SELECT date FROM board_cache').all().results
    expect(left.map((r) => r.date)).toEqual([DAY])
    // …and the running counts of the pruned days.
    for (const t of ['day_best', 'day_hist'])
      expect(
        db.prepare(`SELECT DISTINCT date FROM ${t}`).all().results,
      ).toEqual([{ date: DAY }])
  })
})

describe('reads that must not grow with the player count', () => {
  it('an account’s recent days are found by key, not by walking every player’s rows', () => {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + PROGRESS_DAYS_SQL)
      .bind(
        'usa',
        'acct:1',
        '2026-10-27',
        '2026-10-28',
        '2026-10-29',
        '2026-10-30',
      )
      .all()
      .results.map((r) => r.detail)
      .join('\n')
    expect(plan).toContain('(board=? AND date=? AND client_id=?)')
    expect(plan).not.toContain('idx_scores_rank')
  })

  it('an empty day is not written to the cache (a read must not mint rows)', async () => {
    await boardSnapshot(db, 'usa', '2031-01-01', NOW)
    expect(db.prepare('SELECT COUNT(*) AS n FROM board_cache').first().n).toBe(
      0,
    )
  })
})

describe('running counts (migration 0006): the standing never re-reads the day', () => {
  /** What the counts must equal, straight from the score rows. */
  const truth = () => {
    const best = db
      .prepare(
        `SELECT board, date, client_id, MAX(score) AS score FROM scores
         GROUP BY board, date, client_id ORDER BY board, date, client_id`,
      )
      .all().results
    const hist = {}
    for (const b of best) {
      const day = (hist[`${b.board}|${b.date}`] ??= {})
      day[b.score] = (day[b.score] ?? 0) + 1
    }
    return { best: best.map((b) => ({ ...b })), hist }
  }
  const stored = () => {
    const best = db
      .prepare(
        `SELECT board, date, client_id, score FROM day_best
         ORDER BY board, date, client_id`,
      )
      .all().results
    const hist = {}
    for (const r of db.prepare('SELECT * FROM day_hist').all().results) {
      const counts = parseCounts(r.counts)
      // A day whose last player left keeps an all-zero row until the prune.
      if (Object.keys(counts).length) hist[`${r.board}|${r.date}`] = counts
    }
    return { best: best.map((b) => ({ ...b })), hist }
  }

  it('the submit reads two keyed rows — never the day', () => {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + STANDING_SQL)
      .bind('usa', DAY, 'device-A')
      .all()
      .results.map((r) => r.detail)
      .join('\n')
    expect(plan).toContain('day_hist')
    expect(plan).toContain('day_best')
    expect(plan).not.toMatch(/\bscores\b/)
    expect(plan).not.toMatch(/SCAN (?!CONSTANT ROW)/) // two keyed SEARCHes
    expect(plan.match(/SEARCH/g)).toHaveLength(2)
  })

  it('rank, total and best match an exact count for every player', async () => {
    const plays = [
      ['device-A', 400, 'aaaa'],
      ['device-B', 400, 'aaaa'],
      ['device-C', 300, 'aaaa'],
      ['device-A', 350, 'bbbb'], // a lower replay: A stays one competitor at 400
      ['device-C', 450, 'bbbb'], // a higher replay: C moves up
      ['device-D', 0, 'aaaa'],
    ]
    for (const [c, sc, l] of plays) {
      const got = await submit(c, sc, l)
      const best = truth().best.find((b) => b.client_id === c && b.date === DAY)
      const exact = await topScores(db, 'usa', DAY, 100, best.score)
      expect(got).toEqual({
        rank: exact.rank,
        total: exact.total,
        best: best.score,
      })
    }
    expect(stored()).toEqual(truth())
  })

  it('stay exact through every kind of write (randomised)', async () => {
    // A small deterministic generator: the same sequence on every run.
    let seed = 20261231
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      // The HIGH bits: this generator's low bits cycle with a tiny period,
      // and `seed % n` left some kinds of write almost never chosen.
      return (seed >>> 12) % n
    }
    const clients = ['d1', 'd2', 'd3', 'd4', 'acct:1', 'acct:2']
    const days = [DAY, '2026-10-30']
    const lineups = ['aaaa', 'bbbb', 'cccc']
    const ran = {}
    for (let step = 0; step < 600; step++) {
      const c = clients[rnd(clients.length)]
      const d = days[rnd(days.length)]
      const l = lineups[rnd(lineups.length)]
      const op = rnd(10)
      const kind = Math.max(op, 5)
      ran[kind] = (ran[kind] ?? 0) + 1
      if (op < 6) await submit(c, rnd(21) * 25, l, d)
      else if (op === 6)
        db.prepare(
          `DELETE FROM scores WHERE client_id = ?1 AND date = ?2 AND lineup = ?3`,
        )
          .bind(c, d, l)
          .run()
      else if (op === 7) {
        // What signing in does: fold a device's rows into an account…
        const to = c.startsWith('acct:') ? 'acct:2' : 'acct:1'
        if (to !== c) {
          db.prepare(
            `INSERT INTO scores (board, date, client_id, lineup, score, rounds, created_at, updated_at)
             SELECT board, date, ?2, lineup, score, rounds, created_at, updated_at
               FROM scores WHERE client_id = ?1
             ON CONFLICT(board, date, client_id, lineup) DO UPDATE SET
               score = MAX(score, excluded.score)`,
          )
            .bind(c, to)
            .run()
          db.prepare(`DELETE FROM scores WHERE client_id = ?1`).bind(c).run()
        }
      } else if (op === 8)
        // …a hand edit of a score, down as well as up…
        db.prepare(
          `UPDATE scores SET score = ?4 WHERE client_id = ?1 AND date = ?2 AND lineup = ?3`,
        )
          .bind(c, d, l, rnd(21) * 25)
          .run()
      // …and a row moved to another day.
      else
        db.prepare(
          `UPDATE OR IGNORE scores SET date = ?4 WHERE client_id = ?1 AND date = ?2 AND lineup = ?3`,
        )
          .bind(c, d, l, days[rnd(days.length)])
          .run()
      expect(stored(), `after step ${step}`).toEqual(truth())
    }
    // Every kind of write ran MANY times (5 submit, 6 delete, 7 fold, 8 edit,
    // 9 move): a generator that starves one kind must fail here.
    for (const kind of [5, 6, 7, 8, 9])
      expect(ran[kind] ?? 0, `kind ${kind}`).toBeGreaterThan(20)
  })

  it('the migration counts the results already stored', async () => {
    db = freshDb({ before: '0006' })
    await upsertExact('device-A', 400, 'aaaa')
    await upsertExact('device-A', 350, 'bbbb')
    await upsertExact('device-B', 400, 'aaaa')
    await upsertExact('device-C', 125, 'aaaa', '2026-10-30')
    db.applyMigration('0006_running_counts.sql')
    expect(stored()).toEqual(truth())
    expect(stored().hist).toEqual({
      [`usa|${DAY}`]: { 400: 2 },
      'usa|2026-10-30': { 125: 1 },
    })
    // Applying it again changes nothing (it is safe to re-run).
    db.applyMigration('0006_running_counts.sql')
    expect(stored()).toEqual(truth())
    // And from here the triggers carry on.
    await submit('device-D', 500, 'aaaa')
    expect(stored()).toEqual(truth())
  })

  it('re-running the file REPAIRS wrong counts, with results arriving meanwhile', async () => {
    const sql = readFileSync(
      new URL('./migrations/0006_running_counts.sql', import.meta.url),
      'utf8',
    )
    // The four backfill statements at the end of the file.
    const backfill = sql
      .slice(sql.lastIndexOf('END;') + 4)
      .replace(/--.*$/gm, '')
      .split(';')
      .map((q) => q.trim())
      .filter(Boolean)
    expect(backfill).toHaveLength(4)
    const EMPTY_DAY = '2026-10-31'
    for (let gap = 0; gap <= backfill.length; gap++) {
      db = freshDb()
      await submit('device-A', 400, 'aaaa')
      await submit('device-B', 300, 'aaaa')
      await submit('device-C', 300, 'aaaa', '2026-10-30')
      // Corrupt everything a repair is for: a missing best, a stale best for
      // a player with no rows, wrong and extra buckets, a day with players
      // and no counts row, and a counts row for a day nobody is on.
      db.exec(`
        DELETE FROM day_best WHERE client_id = 'device-A';
        INSERT INTO day_best (board, date, client_id, score)
          VALUES ('usa', '${DAY}', 'ghost', 500);
        UPDATE day_hist SET counts = '{"s300":7,"s450":2}' WHERE date = '${DAY}';
        DELETE FROM day_hist WHERE date = '2026-10-30';
        INSERT INTO day_hist (board, date, counts)
          VALUES ('usa', '${EMPTY_DAY}', '{"s400":3}');
      `)
      for (let i = 0; i <= backfill.length; i++) {
        if (i === gap) {
          // Results land mid-repair — one of them on the day whose stale
          // counts row has nobody behind it.
          await submit('device-D', 300, 'aaaa', EMPTY_DAY)
          await submit('device-B', 450, 'bbbb')
          await submit('device-E', 125, 'aaaa', '2026-10-30')
        }
        if (i < backfill.length) db.exec(backfill[i])
      }
      // A second pass is what an operator does if the check still complains;
      // one pass must already be enough.
      expect(stored(), `results before repair statement ${gap}`).toEqual(
        truth(),
      )
    }
  })

  it('dayCounts + boardView give the field size and the rank of any score', async () => {
    await submit('device-A', 400, 'aaaa')
    await submit('device-B', 300, 'aaaa')
    await submit('device-C', 300, 'aaaa')
    const counts = await dayCounts(db, 'usa', DAY)
    expect(counts).toEqual({ 400: 1, 300: 2 })
    const snap = await boardSnapshot(db, 'usa', DAY, NOW)
    expect(boardView(snap, counts, 300)).toMatchObject({ total: 3, rank: 2 })
    expect(boardView(snap, counts, 500).rank).toBe(1)
    expect(boardView(snap, counts, 0).rank).toBe(4)
    expect(await dayCounts(db, 'usa', '2031-01-01')).toEqual({})
  })

  it('the prune finds the old counts by key (no scan of every stored day)', () => {
    for (const t of ['day_best', 'day_hist']) {
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN DELETE FROM ${t} WHERE board = ?2 AND date < ?1`,
        )
        .bind('2026-08-01', 'usa')
        .all()
        .results.map((r) => r.detail)
        .join('\n')
      expect(plan).toMatch(/SEARCH .*\(board=\? AND date<\?\)/)
    }
  })

  it('a result submitted while the migration runs is still counted', async () => {
    // The old worker keeps taking results during the migration. Run the file
    // one statement at a time with a submit after each: whatever point a
    // result lands at, the counts end up exact.
    db = freshDb({ before: '0006' })
    await upsertExact('device-A', 400, 'aaaa')
    await upsertExact('device-B', 300, 'aaaa')
    const sql = readFileSync(
      new URL('./migrations/0006_running_counts.sql', import.meta.url),
      'utf8',
    )
    // Split into statements, keeping each trigger body whole.
    const statements = []
    let current = []
    let inBody = false
    for (const line of sql.split('\n')) {
      if (line.startsWith('--') || (!line.trim() && !current.length)) continue
      current.push(line)
      if (line === 'BEGIN') inBody = true
      const ends = inBody ? line === 'END;' : line.trimEnd().endsWith(';')
      if (!ends) continue
      statements.push(current.join('\n'))
      current = []
      inBody = false
    }
    // Two tables, three triggers, four backfill statements.
    expect(statements).toHaveLength(9)
    // No statement empties a table: re-running the file as a repair, with
    // the worker live, must never leave a day's counts empty mid-way. (A
    // DELETE on either table must carry a NOT EXISTS condition.)
    for (const st of statements)
      if (/^DELETE FROM day_(best|hist)\b/.test(st))
        expect(st).toMatch(/WHERE NOT EXISTS/)
    let n = 0
    for (const st of statements) {
      db.exec(st)
      await upsertExact(`late-${n}`, 25 * (n % 21), 'aaaa')
      await upsertExact('device-A', 400 + n, `l${n}`) // an existing player too
      n++
    }
    expect(stored()).toEqual(truth())
  })

  it('unreadable counts are an empty day, not a crash', () => {
    for (const bad of [null, undefined, '', 'nope', '[1,2]'])
      expect(parseCounts(bad)).toEqual({})
    // Junk entries are dropped; zeros too (a count that went back to nothing).
    expect(
      parseCounts('{"s400":"x","zz":3,"s-1":2,"s300":2,"s250":0,"s501":1}'),
    ).toEqual({ 300: 2 })
  })

  it('the migration file is written the way D1’s remote splitter needs', () => {
    const sql = readFileSync(
      new URL('./migrations/0006_running_counts.sql', import.meta.url),
      'utf8',
    )
    expect(sql).not.toContain('\r')
    for (const comment of sql.match(/--.*$/gm) ?? [])
      expect(comment).not.toMatch(/;|\b(begin|end)\b/i)
    expect(sql.match(/^BEGIN$/gm)).toHaveLength(3)
    expect(sql.match(/^END;$/gm)).toHaveLength(3)
    expect(sql).not.toMatch(/\bbegin\b|\bend\b/) // never lower case
  })
})

describe('lazy prune (pruneIfDue)', () => {
  it('prunes once per UTC day and is a no-op until the next day', async () => {
    const now = new Date('2026-10-29T12:00:00Z')
    await submit('device-A', 400, 'aaaa', '2026-01-01') // older than 90 days
    await submit('device-A', 400, 'aaaa', DAY)
    expect(await pruneIfDue(db, now)).toBe(1) // ran: one old row gone
    await submit('device-B', 300, 'bbbb', '2026-01-02') // another old row…
    expect(await pruneIfDue(db, now)).toBeNull() // …but today's prune already ran
    expect(await pruneIfDue(db, new Date('2026-10-30T00:00:01Z'))).toBe(1) // next UTC day: runs again
    expect((await topScores(db, 'usa', DAY)).total).toBe(1)
  })
})

describe('streaks + retention', () => {
  it('advances a streak across consecutive days and survives a prune', async () => {
    const who = { board: 'usa', clientId: 'device-A' }
    expect(await updateStreak(db, { ...who, date: '2026-10-28' }, NOW)).toEqual(
      { current: 1, best: 1 },
    )
    expect(await updateStreak(db, { ...who, date: '2026-10-29' }, NOW)).toEqual(
      { current: 2, best: 2 },
    )
    // Same-day replay: no change.
    expect(await updateStreak(db, { ...who, date: '2026-10-29' }, NOW)).toEqual(
      { current: 2, best: 2 },
    )
    await submit('device-A', 400, 'aaaa', '2026-01-01')
    await submit('device-A', 400, 'aaaa', DAY)
    expect(await pruneOldScores(db, '2026-08-01')).toBe(1)
    expect((await topScores(db, 'usa', DAY)).total).toBe(1)
    // The streak table is untouched by the prune.
    expect(await updateStreak(db, { ...who, date: '2026-10-30' }, NOW)).toEqual(
      { current: 3, best: 3 },
    )
  })
})
