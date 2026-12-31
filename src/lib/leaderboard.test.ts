import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  BOARD,
  ordinal,
  percentile,
  formatStanding,
  getClientId,
  buildSubmitPayload,
  readStanding,
  submitDailyScore,
  fetchLeaderboard,
  refreshStanding,
  noteServerBest,
  buildLeaderboardRows,
  mergeStreak,
  PERCENTILE_MIN_TOTAL,
} from './leaderboard'
import { log } from './log'

/** In-memory localStorage stub (vitest Node env has no DOM). */
function makeStorageStub(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v))
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    clear: () => map.clear(),
  } as Storage
}

beforeEach(() => {
  vi.stubGlobal('localStorage', makeStorageStub())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('ordinal + percentile', () => {
  it('handles the common cases and the 11–13 exception', () => {
    expect(ordinal(1)).toBe('1st')
    expect(ordinal(2)).toBe('2nd')
    expect(ordinal(3)).toBe('3rd')
    expect(ordinal(4)).toBe('4th')
    expect(ordinal(21)).toBe('21st')
    expect(ordinal(11)).toBe('11th')
    expect(ordinal(112)).toBe('112th')
    expect(percentile(1, 100)).toBe(1)
    expect(percentile(50, 100)).toBe(50)
    expect(percentile(1, 1)).toBe(100)
  })
})

describe('formatStanding', () => {
  it('celebrates the first finisher, keeps small fields plain, adds a percentile at 20+', () => {
    expect(formatStanding({ rank: 1, total: 1 })).toMatch(/first to finish/i)
    expect(formatStanding({ rank: 3, total: 7 })).toBe(
      'You placed 3rd of 7 today',
    )
    expect(formatStanding({ rank: 5, total: PERCENTILE_MIN_TOTAL })).toMatch(
      /of 20 today · top \d+%/,
    )
  })
})

describe('getClientId + buildSubmitPayload', () => {
  it('mints a stable anonymous id and sends board/date/score/lineup — no PII', () => {
    expect(getClientId()).toBe(getClientId())
    const p = buildSubmitPayload({
      dateKey: '2026-10-29',
      score: 420,
      lineup: 'abc123',
      official: true,
    })
    expect(p).toMatchObject({
      board: BOARD,
      date: '2026-10-29',
      score: 420,
      lineup: 'abc123',
    })
    expect(p.clientId).toBe(getClientId())
    expect(JSON.stringify(p)).not.toMatch(/name|email/i)
  })
})

describe('submitDailyScore', () => {
  const args = {
    dateKey: '2026-10-29',
    score: 420,
    lineup: 'abc123',
    official: true,
  }

  it('does NOT submit a non-official game or when no endpoint is configured', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example')
    expect(await submitDailyScore({ ...args, official: false })).toBeNull()
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', '')
    expect(await submitDailyScore(args)).toBeNull()
    expect(f).not.toHaveBeenCalled()
  })

  it('submits an official game, returns + caches the standing (no re-POST on reload)', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example')
    const f = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, rank: 3, total: 47 }),
    }))
    vi.stubGlobal('fetch', f)
    expect(await submitDailyScore(args)).toEqual({ rank: 3, total: 47 })
    expect(f).toHaveBeenCalledOnce()
    expect(readStanding('2026-10-29', 'abc123')).toEqual({ rank: 3, total: 47 })
    await submitDailyScore(args)
    expect(f).toHaveBeenCalledOnce() // served from cache
    // A changed lineup is a new completion → a second POST.
    await submitDailyScore({ ...args, lineup: 'def456', score: 380 })
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('parses the server streak into the standing when present', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          rank: 2,
          total: 10,
          streak: { current: 4, best: 7 },
        }),
      })),
    )
    expect(await submitDailyScore(args)).toEqual({
      rank: 2,
      total: 10,
      streak: { current: 4, best: 7 },
    })
  })

  it('resolves null and logs (status + reason) when rejected; logs on network failure', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: 'invalid lineup' }),
      })),
    )
    const warn = vi.spyOn(log, 'warn')
    expect(await submitDailyScore(args)).toBeNull()
    const rejected = warn.mock.calls.find((c) => /reject/i.test(String(c[1])))
    expect(JSON.stringify(rejected?.[2])).toMatch(/400/)
    expect(JSON.stringify(rejected?.[2])).toMatch(/invalid lineup/)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    expect(await submitDailyScore(args)).toBeNull()
    const net = warn.mock.calls.find((c) => /network/i.test(String(c[1])))
    expect(JSON.stringify(net?.[2])).toMatch(/offline/)
  })
})

describe('submitDailyScore — the server’s best for the day (issue #76)', () => {
  const submitWith = async (body: unknown) => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => body })),
    )
    return submitDailyScore({
      dateKey: '2026-12-30',
      score: 200,
      lineup: 'best' + Math.random().toString(36).slice(2, 8),
      official: true,
    })
  }
  it('keeps a valid best on the standing', async () => {
    expect(await submitWith({ rank: 1, total: 9, best: 450 })).toEqual({
      rank: 1,
      total: 9,
      best: 450,
    })
  })
  it('drops a missing or malformed one', async () => {
    for (const best of [undefined, '450', 450.5, -1, 501])
      expect(await submitWith({ rank: 1, total: 9, best })).toEqual({
        rank: 1,
        total: 9,
      })
  })
})

describe('noteServerBest (the account finished higher on another device)', () => {
  const seed = (date: string, lineup: string, standing: object) =>
    localStorage.setItem(
      `cps:lb:v1:usa:${date}:${lineup}`,
      JSON.stringify(standing),
    )
  it('raises the best on that day’s cached standings, never lowers it', () => {
    seed('2026-12-30', 'aaaa', { rank: 9, total: 20, best: 300 })
    seed('2026-12-30', 'bbbb', { rank: 9, total: 20 }) // cached before `best`
    seed('2026-12-30', 'cccc', { rank: 1, total: 20, best: 480 })
    seed('2026-12-29', 'aaaa', { rank: 9, total: 20, best: 300 }) // another day
    noteServerBest('2026-12-30', 450)
    expect(readStanding('2026-12-30', 'aaaa')?.best).toBe(450)
    expect(readStanding('2026-12-30', 'bbbb')?.best).toBe(450)
    expect(readStanding('2026-12-30', 'cccc')?.best).toBe(480)
    expect(readStanding('2026-12-29', 'aaaa')?.best).toBe(300)
    // Rank/total are left alone: the refresh recomputes them.
    expect(readStanding('2026-12-30', 'aaaa')).toMatchObject({
      rank: 9,
      total: 20,
    })
  })
  it('ignores junk and never creates a standing', () => {
    for (const bad of [NaN, -1, 501, 4.5]) noteServerBest('2026-12-30', bad)
    noteServerBest('2026-12-30', 450)
    expect(readStanding('2026-12-30', 'aaaa')).toBeNull()
  })
})

describe('fetchLeaderboard', () => {
  it('returns null without an endpoint, on a rejected read, and on a network error', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', '')
    expect(await fetchLeaderboard('2026-10-29')).toBeNull()
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, json: async () => null })),
    )
    const warn = vi.spyOn(log, 'warn')
    expect(await fetchLeaderboard('2026-10-29')).toBeNull()
    expect(JSON.stringify(warn.mock.calls)).toMatch(/503/)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    expect(await fetchLeaderboard('2026-10-29')).toBeNull()
  })

  it('fetches scores + total with board/date query params', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    let calledUrl = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calledUrl = url
        return {
          ok: true,
          json: async () => ({ total: 9, scores: [500, 480] }),
        }
      }),
    )
    // A worker from before accounts sends no names: every row is anonymous.
    // One from before board streaks sends none either: every streak is 0.
    expect(await fetchLeaderboard('2026-10-29')).toMatchObject({
      total: 9,
      scores: [500, 480],
      names: ['', ''],
      streaks: [0, 0],
    })
    expect(calledUrl).toContain(`board=${BOARD}`)
    expect(calledUrl).toContain('date=2026-10-29')
  })
})

describe('fetchLeaderboard rank', () => {
  const stub = (body: unknown) => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url)
        return { ok: true, json: async () => body }
      }),
    )
    return calls
  }

  it('asks for the rank of the given score and returns it', async () => {
    const calls = stub({ total: 750, scores: [500], rank: 312 })
    const data = await fetchLeaderboard('2026-12-30', 259)
    expect(new URL(calls[0]).searchParams.get('score')).toBe('259')
    expect(data?.rank).toBe(312)
  })

  it('sends no score when none is given, and drops a malformed rank', async () => {
    const calls = stub({ total: 750, scores: [500], rank: 'first' })
    const data = await fetchLeaderboard('2026-12-30')
    expect(new URL(calls[0]).searchParams.has('score')).toBe(false)
    expect(data && 'rank' in data).toBe(false)
    for (const rank of [0, -3, 2.5]) {
      stub({ total: 750, scores: [500], rank })
      const d = await fetchLeaderboard('2026-12-30', 259)
      expect(d && 'rank' in d).toBe(false)
    }
  })
})

describe('guesses on the board', () => {
  const pins = [
    [40, -90, 100, 0],
    [41, -91, 100, 0],
    [42, -92, 100, 0],
    [43, -93, 50, 1],
    [44, -94, 50, 0],
  ]
  it('fetchLeaderboard keeps rounds and lineup paired with their score', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          total: 3,
          scores: [400, 'junk', 300],
          rounds: [pins, pins, 'nope'],
          lineups: ['aaaa', 'dropped', 7],
        }),
      })),
    )
    const d = await fetchLeaderboard('2026-10-29')
    expect(d?.scores).toEqual([400, 300])
    expect(d?.rounds).toEqual([pins, null])
    expect(d?.lineups).toEqual(['aaaa', ''])
  })

  it('a worker that predates guesses gives every row none', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ total: 2, scores: [400, 300] }),
      })),
    )
    const d = await fetchLeaderboard('2026-10-29')
    expect(d?.rounds).toEqual([null, null])
    expect(d?.lineups).toEqual(['', ''])
  })

  it('buildLeaderboardRows carries each row’s rounds and lineup through the sort', () => {
    const rows = buildLeaderboardRows([300, 400], [], [], '', [], {
      rounds: [null, pins as never],
      lineups: ['bbbb', 'aaaa'],
    })
    expect(rows.map((r) => [r.score, r.lineup, r.rounds])).toEqual([
      [400, 'aaaa', pins],
      [300, 'bbbb', null],
    ])
    // Omitted → none.
    expect(buildLeaderboardRows([300])[0]).toMatchObject({
      rounds: null,
      lineup: '',
    })
  })
})

describe('fetchLeaderboard names', () => {
  it('keeps each display name paired with its score', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          total: 3,
          scores: [500, 'junk', 480],
          names: ['Spicy Al', 'Dropped', 7],
          streaks: [12, 99, 3],
        }),
      })),
    )
    expect(await fetchLeaderboard('2026-10-29')).toMatchObject({
      total: 3,
      scores: [500, 480],
      names: ['Spicy Al', ''],
      streaks: [12, 3],
    })
  })

  it('reads a malformed streak as 0 (never a negative, fraction or string)', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example/')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          total: 4,
          scores: [500, 480, 460, 440],
          streaks: ['7', -2, 2.5],
        }),
      })),
    )
    expect((await fetchLeaderboard('2026-10-29'))?.streaks).toEqual([
      0, 0, 0, 0,
    ])
  })
})

describe('signed-in submissions', () => {
  it('the payload carries the session token and the rounds', () => {
    const rounds: [number, number, number, number][] = [[42, -83, 100, 0]]
    const p = buildSubmitPayload({
      dateKey: '2026-10-29',
      score: 100,
      lineup: 'abc123',
      official: true,
      token: 'f'.repeat(48),
      rounds,
    })
    expect(p.token).toBe('f'.repeat(48))
    expect(p.rounds).toEqual(rounds)
  })

  it('the payload carries the device’s own streak, for the server to reconcile', () => {
    const streak = { current: 5, best: 9, last: '2026-10-29' }
    expect(
      buildSubmitPayload({
        dateKey: '2026-10-29',
        score: 100,
        lineup: 'abc123',
        official: true,
        streak,
      }).streak,
    ).toEqual(streak)
  })

  it('`force` re-posts past a cached standing (handing a day to the account)', async () => {
    vi.stubEnv('VITE_LEADERBOARD_ENDPOINT', 'https://lb.example')
    const f = vi.fn(async () => ({
      ok: true,
      json: async () => ({ rank: 1, total: 1 }),
    }))
    vi.stubGlobal('fetch', f)
    const args = {
      dateKey: '2026-10-29',
      score: 420,
      lineup: 'abc123',
      official: true,
    }
    await submitDailyScore(args)
    await submitDailyScore(args) // cached: no second POST
    expect(f).toHaveBeenCalledTimes(1)
    await submitDailyScore({ ...args, force: true })
    expect(f).toHaveBeenCalledTimes(2)
  })
})

describe('mergeStreak', () => {
  it('shows the larger of local and server per field, and local alone without a server value', () => {
    expect(
      mergeStreak({ current: 30, best: 30 }, { current: 1, best: 1 }),
    ).toEqual({
      current: 30,
      best: 30,
    })
    expect(
      mergeStreak({ current: 2, best: 9 }, { current: 5, best: 5 }),
    ).toEqual({
      current: 5,
      best: 9,
    })
    expect(mergeStreak({ current: 3, best: 4 }, null)).toEqual({
      current: 3,
      best: 4,
    })
  })
})

describe('buildLeaderboardRows', () => {
  it('ranks highest-first with ties sharing a rank and flags the viewer once', () => {
    expect(buildLeaderboardRows([420, 480, 480, 300])).toMatchObject([
      { rank: 1, score: 480, name: '', streak: 0, you: false },
      { rank: 1, score: 480, name: '', streak: 0, you: false },
      { rank: 3, score: 420, name: '', streak: 0, you: false },
      { rank: 4, score: 300, name: '', streak: 0, you: false },
    ])
    const rows = buildLeaderboardRows([480, 420, 420], [420])
    expect(rows.filter((r) => r.you)).toHaveLength(1)
    expect(rows.find((r) => r.you)).toMatchObject({ rank: 2, score: 420 })
    expect(buildLeaderboardRows([480, 420], [333]).some((r) => r.you)).toBe(
      false,
    )
  })
})

describe('buildLeaderboardRows with names', () => {
  it('carries each name on its row, in rank order', () => {
    expect(
      buildLeaderboardRows([420, 480], [], ['Late Larry', 'Spicy Al']),
    ).toMatchObject([
      { rank: 1, score: 480, name: 'Spicy Al', streak: 0, you: false },
      { rank: 2, score: 420, name: 'Late Larry', streak: 0, you: false },
    ])
  })
  it('carries each streak on its row, in rank order', () => {
    expect(
      buildLeaderboardRows(
        [420, 480],
        [],
        ['Late Larry', 'Spicy Al'],
        '',
        [3, 12],
      ).map((r) => [r.name, r.streak]),
    ).toEqual([
      ['Spicy Al', 12],
      ['Late Larry', 3],
    ])
  })
  it('among tied scores, highlights the row with the viewer’s own name', () => {
    const rows = buildLeaderboardRows(
      [480, 480, 480],
      [480],
      ['', 'Stranger', 'Spicy Al'],
      'Spicy Al',
    )
    expect(rows.map((r) => r.you)).toEqual([false, false, true])
  })
  it('falls back to the first equal score when the name is not on the list', () => {
    const rows = buildLeaderboardRows([480, 480], [480], ['', ''], 'Spicy Al')
    expect(rows.map((r) => r.you)).toEqual([true, false])
  })
  it('never falls back to a row under someone else’s name', () => {
    // Signed in but renamed since the board was read, or signed in after
    // finishing: an unnamed tied row can be ours, a named stranger's cannot.
    expect(
      buildLeaderboardRows([480, 480], [480], ['Stranger', ''], 'Spicy Al').map(
        (r) => r.you,
      ),
    ).toEqual([false, true])
    expect(
      buildLeaderboardRows([480], [480], ['Stranger'], 'Spicy Al')[0].you,
    ).toBe(false)
    // An anonymous viewer likewise.
    expect(
      buildLeaderboardRows([480, 480], [480], ['Stranger', '']).map(
        (r) => r.you,
      ),
    ).toEqual([false, true])
  })
})

describe('refreshStanding', () => {
  it('uses the server’s fresh rank below a capped window (issue #74: stuck at 157th)', () => {
    // Finished 157th of ~400; the field has since grown to 750.
    expect(
      refreshStanding(
        { rank: 157, total: 400, streak: { current: 3, best: 3 } },
        { total: 750, scores: [500, 480, 460], rank: 289 },
        300,
      ),
    ).toEqual({ rank: 289, total: 750, streak: { current: 3, best: 3 } })
  })
  it('the field never shrinks and is never smaller than the rank', () => {
    // The board read comes from a snapshot up to a minute old, so its total
    // can trail the one the submit returned, or miss the viewer themselves.
    expect(
      refreshStanding(
        { rank: 800, total: 803 },
        { total: 799, scores: [500], rank: 801 },
        10,
      ),
    ).toEqual({ rank: 801, total: 803 })
    expect(
      refreshStanding(
        { rank: 1, total: 1 },
        { total: 4, scores: [500], rank: 5 },
        10,
      ),
    ).toEqual({ rank: 5, total: 5 })
  })
  it('carries the server’s best through a refresh', () => {
    expect(
      refreshStanding(
        { rank: 1, total: 9, best: 450 },
        { total: 9, scores: [500], rank: 2 },
        450,
      ),
    ).toEqual({ rank: 2, total: 9, best: 450 })
  })
  it('the server’s rank also wins inside the window', () => {
    expect(
      refreshStanding(
        { rank: 1, total: 3 },
        { total: 5, scores: [500, 480, 460, 440, 420], rank: 3 },
        460,
      ).rank,
    ).toBe(3)
  })
  it('refreshes total and recomputes an exact rank inside the returned window', () => {
    expect(
      refreshStanding(
        { rank: 2, total: 3 },
        { total: 5, scores: [500, 480, 460, 440, 420] },
        460,
      ),
    ).toEqual({ rank: 3, total: 5 })
    expect(
      refreshStanding(
        { rank: 1, total: 50 },
        { total: 200, scores: [500, 480, 460] },
        460,
      ),
    ).toEqual({ rank: 3, total: 200 })
  })
  it('keeps the cached rank (floored at window + 1) below a capped window, and keeps the streak', () => {
    expect(
      refreshStanding(
        { rank: 150, total: 80 },
        { total: 200, scores: [500, 480, 460] },
        300,
      ),
    ).toEqual({ rank: 150, total: 200 })
    expect(
      refreshStanding(
        { rank: 2, total: 10 },
        { total: 200, scores: [500, 480, 460] },
        300,
      ).rank,
    ).toBe(4)
    expect(
      refreshStanding(
        { rank: 1, total: 1, streak: { current: 4, best: 7 } },
        { total: 2, scores: [500, 480] },
        500,
      ),
    ).toEqual({ rank: 1, total: 2, streak: { current: 4, best: 7 } })
  })
})
