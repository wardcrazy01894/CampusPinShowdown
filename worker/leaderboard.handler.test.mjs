import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import handler from './leaderboard.mjs'
import { utcDateKey, previousDateKey } from './leaderboard-lib.mjs'

/**
 * Handler-level tests for the Worker's `fetch`/`scheduled`: the whole request
 * path with a mocked `env` (fake D1 + KV rate limiter) and a mocked global
 * `fetch` (Turnstile), so the abuse-control branches can't regress silently.
 */

const ORIGIN = 'https://wardcrazy01894.github.io'
const TODAY = utcDateKey(new Date())
const CLIENT = '3f1a9c2e-7b4d-4e1a-9c2e-7b4d4e1a9c2e'

// Fake D1: batch() returns [upsertResult, standingResult].
/** `day_hist.counts` for a day where `better` of `total` players have a
 *  perfect 500 and the rest have 0. */
const countsJson = ({ better = 0, total = 0 }) =>
  JSON.stringify({
    ...(better > 0 ? { s500: better } : {}),
    ...(total - better > 0 ? { s0: total - better } : {}),
  })

/**
 * One SQL-aware fake D1 for every route in this file. What each statement
 * gets back is decided by the table it names:
 *   submit   batch([upsert, standing]) → the day's counts + the player's best
 *            (`rankRow`: `better` of `total` players beat this one; `best`
 *            defaults to 250, between the two groups countsJson makes)
 *   read     board_cache lookup → `cache` (null = a miss, so the list is
 *            rebuilt from `scores`); day_hist → the counts
 *   streak   anything else answered by first() → `prevStreak`
 */
const fakeD1 = ({
  rankRow = { better: 2, total: 10 },
  scores = [480, 455, 420],
  view = { better: 0, total: scores.length },
  cache = null,
  prevStreak = null,
} = {}) => {
  const make = (sql = '') => {
    const stmt = {
      bind: () => stmt,
      first: async () => {
        if (/FROM board_cache/.test(sql)) return cache
        if (/FROM day_hist/.test(sql)) return { counts: countsJson(view) }
        return prevStreak
      },
      all: async () => ({ results: scores.map((score) => ({ score })) }),
      run: async () => ({ meta: { changes: 1 } }),
    }
    return stmt
  }
  return {
    prepare: vi.fn(make),
    batch: vi.fn(async () => [
      { results: [] },
      {
        results: [{ counts: countsJson(rankRow), best: rankRow.best ?? 250 }],
      },
    ]),
  }
}

const fakeDB = (rankRow) => fakeD1({ rankRow })
const fakeViewDB = (scores, total = scores?.length ?? 3, better = 0) =>
  fakeD1({ scores, view: { better, total } })
const fakeDBWithStreak = (
  rankRow = { better: 2, total: 7 },
  prevStreak = null,
) => fakeD1({ rankRow, prevStreak })

// KV stub for the per-IP rate limiter fallback (env.RL).
const kv = (count = 0) => ({
  get: vi.fn(async () => (count ? String(count) : null)),
  put: vi.fn(async () => {}),
})

const makeEnv = (over = {}) => ({
  ALLOWED_ORIGIN: ORIGIN,
  DB: fakeDB(),
  RL: kv(0),
  ...over,
})

const post = (body, { origin = ORIGIN, headers = {} } = {}) =>
  new Request('https://worker.example/', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.7',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const get = (qs, { origin = ORIGIN } = {}) =>
  new Request(`https://worker.example/?${qs}`, {
    method: 'GET',
    headers: { Origin: origin, 'CF-Connecting-IP': '203.0.113.7' },
  })

const goodBody = (over = {}) => ({
  board: 'usa',
  date: TODAY,
  score: 420,
  clientId: CLIENT,
  lineup: 'abc123',
  ...over,
})

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      if (String(url).includes('siteverify'))
        return { json: async () => ({ success: globalThis.__turnstileOk }) }
      throw new Error('unexpected fetch ' + url)
    }),
  )
  globalThis.__turnstileOk = true
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete globalThis.__turnstileOk
})

describe('leaderboard worker handler', () => {
  it('answers CORS preflight (OPTIONS) advertising GET + POST', async () => {
    const res = await handler.fetch(
      new Request('https://worker.example/', {
        method: 'OPTIONS',
        headers: { Origin: ORIGIN },
      }),
      makeEnv(),
    )
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST')
  })

  it('rejects an unsupported method (PUT) with 405', async () => {
    const res = await handler.fetch(
      new Request('https://worker.example/', {
        method: 'PUT',
        headers: { Origin: ORIGIN },
      }),
      makeEnv(),
    )
    expect(res.status).toBe(405)
  })

  it('GET returns the day’s top scores + total', async () => {
    const env = makeEnv({ DB: fakeViewDB([480, 455, 420], 12) })
    const res = await handler.fetch(get(`board=usa&date=${TODAY}`), env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      total: 12,
      scores: [480, 455, 420],
      // Anonymous devices have no name ('' → the board shows none).
      names: ['', '', ''],
      // No streak row → 0 (the board shows a streak only above 1).
      streaks: [0, 0, 0],
      // No stored rounds / lineup on these rows.
      lineups: ['', '', ''],
      rounds: [null, null, null],
    })
  })

  it('GET with a score also returns that score’s fresh rank', async () => {
    const env = makeEnv({ DB: fakeViewDB([480, 455, 420], 750, 311) })
    const res = await handler.fetch(
      get(`board=usa&date=${TODAY}&score=259`),
      env,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ total: 750, rank: 312 })
  })

  it('GET ignores a junk score: the board still loads, with no rank', async () => {
    const env = makeEnv({ DB: fakeViewDB([480], 9, 5) })
    const res = await handler.fetch(
      get(`board=usa&date=${TODAY}&score=lots`),
      env,
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.scores).toEqual([480])
    expect('rank' in body).toBe(false)
  })

  it('GET serves a fresh stored snapshot without reading the scores; the counts are live', async () => {
    // A snapshot stored before the running counts also carried `bests`: it
    // is still served, and that key never reaches the response.
    const snap = {
      scores: [480],
      names: ['Spicy Al'],
      streaks: [3],
      lineups: ['aaaa'],
      rounds: [null],
      bests: [480, 300, 100],
    }
    // Stamped a second ago, and BEFORE the request: read lazily it could
    // land a millisecond after the handler's own clock read, which looks
    // like a snapshot from the future and is rebuilt.
    const db = fakeD1({
      cache: { updated_at: Date.now() - 1000, payload: JSON.stringify(snap) },
      view: { better: 2, total: 5 },
    })
    const all = vi.fn()
    const prepare = db.prepare
    db.prepare = vi.fn((sql) => ({ ...prepare(sql), all }))
    const res = await handler.fetch(
      get(`board=usa&date=${TODAY}&score=200`),
      makeEnv({ DB: db }),
    )
    const body = await res.json()
    expect(body).toMatchObject({
      total: 5,
      rank: 3,
      scores: [480],
      names: ['Spicy Al'],
    })
    expect('bests' in body).toBe(false)
    expect(all).not.toHaveBeenCalled() // the list was not rebuilt
    expect(db.batch).not.toHaveBeenCalled()
  })

  it('GET rejects an unknown board / malformed date with 400', async () => {
    expect(
      (
        await handler.fetch(
          get(`board=mars&date=${TODAY}`),
          makeEnv({ DB: fakeViewDB() }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await handler.fetch(
          get('board=usa&date=nope'),
          makeEnv({ DB: fakeViewDB() }),
        )
      ).status,
    ).toBe(400)
  })

  it('GET is rate-limited too (shared per-IP budget)', async () => {
    const res = await handler.fetch(
      get(`board=usa&date=${TODAY}`),
      makeEnv({ RL: kv(30), DB: fakeViewDB() }),
    )
    expect(res.status).toBe(429)
  })

  it('fails CLOSED (503) when no rate-limit or Turnstile is configured', async () => {
    const res = await handler.fetch(
      post(goodBody()),
      makeEnv({ RL: undefined }),
    )
    expect(res.status).toBe(503)
  })

  it('rejects a disallowed Origin with 403', async () => {
    const res = await handler.fetch(
      post(goodBody(), { origin: 'https://evil.example' }),
      makeEnv(),
    )
    expect(res.status).toBe(403)
  })

  it('returns 503 when the D1 binding is missing', async () => {
    const res = await handler.fetch(
      post(goodBody()),
      makeEnv({ DB: undefined }),
    )
    expect(res.status).toBe(503)
  })

  it('rejects an oversized body (413) via Content-Length', async () => {
    const res = await handler.fetch(
      post(goodBody(), { headers: { 'Content-Length': '999999' } }),
      makeEnv(),
    )
    expect(res.status).toBe(413)
  })

  it('rate-limits per IP (429) once the KV counter is at the cap', async () => {
    const res = await handler.fetch(post(goodBody()), makeEnv({ RL: kv(30) }))
    expect(res.status).toBe(429)
  })

  it('uses the native rate limiter when bound', async () => {
    const limit = vi.fn(async () => ({ success: false }))
    const res = await handler.fetch(
      post(goodBody()),
      makeEnv({ RL: undefined, RATE_LIMITER: { limit } }),
    )
    expect(res.status).toBe(429)
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.7' })
  })

  it('rejects invalid JSON with 400', async () => {
    const res = await handler.fetch(post('{ not json'), makeEnv())
    expect(res.status).toBe(400)
  })

  it('rejects a failed Turnstile check with 403 (when configured)', async () => {
    globalThis.__turnstileOk = false
    const res = await handler.fetch(
      post(goodBody({ turnstileToken: 'tok' })),
      makeEnv({ TURNSTILE_SECRET: 'secret' }),
    )
    expect(res.status).toBe(403)
  })

  it('rejects an unknown board / out-of-window date / bad score with 400', async () => {
    const r1 = await handler.fetch(post(goodBody({ board: 'mars' })), makeEnv())
    expect(r1.status).toBe(400)
    expect((await r1.json()).error).toMatch(/unknown board/)
    const r2 = await handler.fetch(
      post(goodBody({ date: '2020-01-01' })),
      makeEnv(),
    )
    expect(r2.status).toBe(400)
    expect((await r2.json()).error).toMatch(/date out of range/)
    const r3 = await handler.fetch(post(goodBody({ score: 9999 })), makeEnv())
    expect(r3.status).toBe(400)
    expect((await r3.json()).error).toMatch(/invalid score/)
  })

  it('returns 200 with rank = better + 1 and total on the happy path', async () => {
    const env = makeEnv({ DB: fakeDB({ better: 2, total: 47 }) })
    const res = await handler.fetch(post(goodBody()), env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      rank: 3,
      total: 47,
      best: 250,
      streak: { current: 1, best: 1 },
    })
    expect(env.DB.batch).toHaveBeenCalledOnce()
  })

  it('passes the player’s best for the day through when the query reports it', async () => {
    const env = makeEnv({ DB: fakeDB({ better: 0, total: 9, best: 450 }) })
    const res = await handler.fetch(post(goodBody({ score: 200 })), env)
    expect(await res.json()).toMatchObject({ rank: 1, total: 9, best: 450 })
  })

  it('kicks the lazy prune after a successful submit via ctx.waitUntil (never on the response path)', async () => {
    const env = makeEnv({ DB: fakeDBWithStreak({ better: 0, total: 1 }, null) })
    const pending = []
    const res = await handler.fetch(post(goodBody()), env, {
      waitUntil: (p) => pending.push(p),
    })
    expect(res.status).toBe(200)
    expect(pending).toHaveLength(1)
    await Promise.allSettled(pending)
  })

  it('still answers 200 when the lazy prune throws (logged, best-effort)', async () => {
    const db = fakeDBWithStreak({ better: 0, total: 1 }, null)
    const stmt = {
      bind: () => stmt,
      first: async () => {
        throw new Error('META_D1_ERROR')
      },
      run: async () => ({ meta: { changes: 1 } }),
    }
    db.prepare = vi.fn((sql) =>
      /meta/.test(sql)
        ? stmt
        : { bind: () => ({ first: async () => null, run: async () => ({}) }) },
    )
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pending = []
    const res = await handler.fetch(post(goodBody()), makeEnv({ DB: db }), {
      waitUntil: (p) => pending.push(p),
    })
    expect(res.status).toBe(200)
    await Promise.allSettled(pending)
    expect(JSON.stringify(spy.mock.calls)).toMatch(/lazy prune/)
    spy.mockRestore()
  })

  it('returns a starting streak of 1 for a first-ever play', async () => {
    const env = makeEnv({ DB: fakeDBWithStreak({ better: 0, total: 1 }, null) })
    const res = await handler.fetch(post(goodBody()), env)
    expect(await res.json()).toEqual({
      ok: true,
      rank: 1,
      total: 1,
      best: 250,
      streak: { current: 1, best: 1 },
    })
  })

  it('increments the streak when yesterday was played', async () => {
    const prev = {
      current: 3,
      best: 4,
      last_played_date: previousDateKey(TODAY),
    }
    const env = makeEnv({ DB: fakeDBWithStreak({ better: 1, total: 9 }, prev) })
    const res = await handler.fetch(post(goodBody()), env)
    expect((await res.json()).streak).toEqual({ current: 4, best: 4 })
  })

  it('still returns the standing if the streak write fails (best-effort, logged)', async () => {
    const db = fakeDBWithStreak({ better: 2, total: 7 }, null)
    db.prepare = vi.fn(() => ({
      bind: () => ({
        first: async () => {
          throw new Error('streak D1 error')
        },
        run: async () => ({}),
      }),
    }))
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await handler.fetch(post(goodBody()), makeEnv({ DB: db }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, rank: 3, total: 7 })
    expect(body.streak).toBeUndefined()
    expect(JSON.stringify(spy.mock.calls)).toMatch(/streak/i)
    spy.mockRestore()
  })

  it('degrades to 503 (not 500) when D1 throws, and logs the failure', async () => {
    const broken = fakeDB()
    broken.batch = vi.fn(async () => {
      throw new Error('D1_ERROR')
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await handler.fetch(post(goodBody()), makeEnv({ DB: broken }))
    expect(res.status).toBe(503)
    const logged = JSON.stringify(spy.mock.calls)
    expect(logged).toMatch(/submit/i)
    expect(logged).toMatch(/D1_ERROR/)
    spy.mockRestore()
  })

  it('logs the failure when the GET board read throws', async () => {
    const broken = fakeViewDB()
    broken.prepare = vi.fn(() => {
      throw new Error('READ_D1_ERROR')
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await handler.fetch(
      get(`board=usa&date=${TODAY}`),
      makeEnv({ DB: broken }),
    )
    expect(res.status).toBe(503)
    expect(JSON.stringify(spy.mock.calls)).toMatch(/READ_D1_ERROR/)
    spy.mockRestore()
  })
})

describe('leaderboard worker scheduled (retention prune)', () => {
  const pruneDB = () => {
    const calls = { all: [], bound: null }
    const stmt = {
      bind: (...args) => {
        calls.bound = args
        return stmt
      },
      run: vi.fn(async () => ({ meta: { changes: 4 } })),
    }
    return {
      calls,
      prepare: vi.fn((sql) => {
        calls.all.push(sql)
        return stmt
      }),
    }
  }
  const ctx = () => ({ waitUntil: (p) => p })

  it('prunes scores older than the retention cutoff, then their running counts', async () => {
    const db = pruneDB()
    // Wait for the whole prune (waitUntil's promise), not just its first step.
    const pending = []
    await handler.scheduled(
      {},
      { DB: db },
      { waitUntil: (p) => pending.push(p) },
    )
    await Promise.all(pending)
    const tables = db.calls.all.map(
      (sql) =>
        /DELETE FROM (\w+) WHERE (?:board = \?2 AND )?date <\s*\?1/.exec(
          sql,
        )?.[1],
    )
    // The counts go AFTER the scores: deleting a score fires the trigger
    // that keeps them, which would re-create a day's row.
    expect(tables).toEqual(['board_cache', 'scores', 'day_best', 'day_hist'])
    expect(db.calls.bound[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('is a no-op when D1 is not bound', async () => {
    await handler.scheduled({}, {}, ctx())
  })

  it('logs when the prune fails', async () => {
    const db = {
      prepare: vi.fn(() => ({
        bind: () => ({
          run: async () => {
            throw new Error('PRUNE_D1_ERROR')
          },
        }),
      })),
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pending = []
    await handler.scheduled(
      {},
      { DB: db },
      { waitUntil: (p) => pending.push(p) },
    )
    await Promise.allSettled(pending)
    expect(JSON.stringify(spy.mock.calls)).toMatch(/prune/i)
    spy.mockRestore()
  })
})
