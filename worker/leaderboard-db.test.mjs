import { describe, it, expect, beforeEach } from 'vitest'
import { freshDb } from './d1-test-helper.mjs'
import {
  upsertAndRank,
  topScores,
  TOP_SCORES_SQL,
  boardSnapshot,
  boardView,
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
    boardView(await boardSnapshot(db, 'usa', DAY, now), score)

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

  it('is reused within the TTL and rebuilt after it', async () => {
    await submit('device-A', 400, 'aaaa')
    expect((await view(T0)).total).toBe(1)
    await submit('device-B', 300, 'aaaa')
    // Still the stored snapshot: no re-read of the day's scores.
    expect((await view(T0 + SNAPSHOT_TTL_MS - 1)).total).toBe(1)
    expect((await view(T0 + SNAPSHOT_TTL_MS)).total).toBe(2)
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
        boardView(await boardSnapshot(db, 'usa', DAY, now, 2)).scores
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

describe('the submit standing query reads the day once', () => {
  it('finds the player’s own best by key and makes a single pass', () => {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + STANDING_SQL)
      .bind('usa', DAY, 'device-A')
      .all()
      .results.map((r) => r.detail)
    expect(plan.filter((d) => d.includes('(board=? AND date=?)'))).toHaveLength(
      1,
    ) // exactly one walk over the day's rows
    expect(plan.join('\n')).toContain('(board=? AND date=? AND client_id=?)')
    expect(plan.join('\n')).not.toContain('idx_scores_rank')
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
