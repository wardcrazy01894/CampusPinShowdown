/**
 * Leaderboard — the day's top scores. A signed-in player's row carries their
 * display name; an anonymous one shows the rank and score only (the server
 * never returns ids). A current streak of 2+ days shows as 🔥N. We rank them
 * (ties share a rank) and highlight the viewer's own score; if they placed
 * outside the shown top-N their standing is shown as a separate line.
 *
 * GUESSES: a row opens to show what that player pinned — the day's recap map
 * with THEIR guesses, and each round's distance and points — when the server
 * sent their rounds and they were played on the same towns the viewer has
 * (same lineup hash; `towns` given). One row is open at a time. The board is
 * only reachable from the results screen, so the day's answers are already
 * known to whoever is looking.
 *
 * Read-only and best-effort: a load failure shows a friendly empty state,
 * never an error that blocks the results screen.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_ROUND_SCORE } from '../lib/scoring'
import { ROUNDS_PER_DAY, puzzleNumber } from '../lib/daily'
import {
  fetchLeaderboard,
  buildLeaderboardRows,
  refreshStanding,
  ordinal,
  type LeaderboardRow,
  type Standing,
} from '../lib/leaderboard'
import { loadAccount } from '../lib/account'
import { resultsFromRounds } from '../lib/sync'
import { formatDistance, scoreEmoji } from '../lib/scoring'
import { RecapMap } from './RecapMap'
import { DEFAULT_BASEMAP, type Basemap } from '../lib/basemap'
import type { RoundResult, Town } from '../types'

export interface LeaderboardProps {
  dateKey: string
  /** The viewer's BEST total today (the board is one row per device). */
  yourScore?: number
  /** The viewer's standing, for the "you placed Xth" line when off the list. */
  yourStanding?: Standing | null
  onClose: () => void
  /** The viewer's own lineup for this day, in play order, with its hash
   *  (progress.ts:lineupHash) and the map's play bounds. Given → rows whose
   *  rounds were played on that lineup can be opened. */
  towns?: Town[]
  lineup?: string
  bounds?: [[number, number], [number, number]]
  /** Imagery for the guesses map; defaults to DEFAULT_BASEMAP. */
  basemap?: Basemap
}

type LoadState =
  | { phase: 'loading' }
  | { phase: 'empty' }
  | {
      phase: 'ready'
      rows: LeaderboardRow[]
      total: number
      you: Standing | null
    }

export function Leaderboard({
  dateKey,
  yourScore,
  yourStanding,
  onClose,
  towns,
  lineup,
  bounds,
  basemap = DEFAULT_BASEMAP,
}: LeaderboardProps) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' })
  // Index of the row whose guesses are open (one at a time), or null.
  const [open, setOpen] = useState<number | null>(null)
  /** Whether that row's pins can be shown over the viewer's towns. */
  const canOpen = (r: LeaderboardRow): boolean =>
    !!towns &&
    !!bounds &&
    !!lineup &&
    r.lineup === lineup &&
    resultsFromRounds(towns, r.rounds) !== null
  const maxTotal = ROUNDS_PER_DAY * MAX_ROUND_SCORE

  useEffect(() => {
    let live = true
    fetchLeaderboard(dateKey, yourScore).then((data) => {
      if (!live) return
      if (!data || data.scores.length === 0) {
        setState({ phase: 'empty' })
        return
      }
      const you =
        yourStanding && yourScore !== undefined
          ? refreshStanding(yourStanding, data, yourScore)
          : (yourStanding ?? null)
      setState({
        phase: 'ready',
        // Flag "you" only when we KNOW we're on the board (a standing came
        // back); otherwise a stranger's equal score would be highlighted.
        rows: buildLeaderboardRows(
          data.scores,
          yourStanding && yourScore !== undefined ? [yourScore] : [],
          data.names,
          // Signed in: among tied scores, the row with our own name is ours.
          loadAccount()?.name,
          data.streaks,
          data,
        ),
        total: data.total,
        you,
      })
    })
    return () => {
      live = false
    }
    // One fetch per open; inputs are stable for a given mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const youShown = state.phase === 'ready' && state.rows.some((r) => r.you)

  return (
    // Styled in index.css (`.board*`, `.page`).
    <section className="page board">
      <div className="board__head">
        <h2 className="results__title">
          🏆 Leaderboard{' '}
          <span className="results__num">#{puzzleNumber(dateKey)}</span>
        </h2>
        <button onClick={onClose} className="btn btn--ghost btn--small">
          ← back
        </button>
      </div>
      <p className="board__sub">
        {dateKey}
        {state.phase === 'ready' && (
          <>
            {' · '}
            {state.total.toLocaleString('en-US')}{' '}
            {state.total === 1 ? 'player' : 'players'} today
          </>
        )}
      </p>

      {state.phase === 'loading' && <p className="board__note">Loading…</p>}

      {state.phase === 'empty' && (
        <p className="board__note">
          No scores yet today — be the first to finish!
        </p>
      )}

      {state.phase === 'ready' && (
        <>
          <ol className="board__rows">
            {state.rows.map((r, i) => {
              const openable = canOpen(r)
              const isOpen = openable && open === i
              const who = (
                <>
                  {medal(r.rank)} {ordinal(r.rank)}
                  {r.name && <span> · {r.name}</span>}
                  {/* A first day is not a streak yet: shown from 2 up. */}
                  {r.streak > 1 && (
                    <span
                      className="board__streak"
                      title={`${r.streak}-day streak`}
                    >
                      {' '}
                      🔥{r.streak}
                    </span>
                  )}
                  {r.you && <span className="board__you"> · you</span>}
                </>
              )
              const score = (
                <span className="board__score">
                  {r.score.toLocaleString('en-US')}{' '}
                  <span className="board__max">
                    / {maxTotal.toLocaleString('en-US')}
                  </span>
                </span>
              )
              const rowClass = r.you
                ? 'board__row board__row--you'
                : 'board__row'
              return (
                <li key={i} className="board__item">
                  {openable ? (
                    // The WHOLE row is the button (a finger-sized target),
                    // not just the name.
                    <button
                      type="button"
                      className={`${rowClass} board__open`}
                      aria-expanded={isOpen}
                      title="See guesses"
                      onClick={() => setOpen(isOpen ? null : i)}
                    >
                      <span className="board__who">
                        {who}
                        <span className="board__caret" aria-hidden="true">
                          {isOpen ? ' ▴' : ' ▾'}
                        </span>
                      </span>
                      {score}
                    </button>
                  ) : (
                    <div className={rowClass}>
                      <span className="board__who">{who}</span>
                      {score}
                    </div>
                  )}
                  {isOpen && towns && bounds && (
                    <Guesses
                      dateKey={dateKey}
                      bounds={bounds}
                      basemap={basemap}
                      towns={towns}
                      rounds={r.rounds}
                    />
                  )}
                </li>
              )
            })}
          </ol>
          {state.total > state.rows.length && (
            <p className="board__more">
              Showing the top {state.rows.length} of{' '}
              {state.total.toLocaleString('en-US')}.
            </p>
          )}
          {!youShown && state.you && (
            <p className="board__placed">
              You placed {ordinal(state.you.rank)} of{' '}
              {state.you.total.toLocaleString('en-US')}
              {yourScore !== undefined &&
                ` · ${yourScore.toLocaleString('en-US')} pts`}
            </p>
          )}
        </>
      )}
    </section>
  )
}

/** One player's day: their pins on the recap map, then round by round. */
function Guesses({
  dateKey,
  bounds,
  basemap,
  towns,
  rounds,
}: {
  dateKey: string
  bounds: [[number, number], [number, number]]
  basemap: Basemap
  towns: Town[]
  rounds: LeaderboardRow['rounds']
}) {
  // Memoised: RecapMap redraws and re-fits whenever `results` changes
  // identity, which would snap a map the player has zoomed back to the whole
  // day on any re-render of the screen above.
  const results = useMemo<RoundResult[]>(
    () => resultsFromRounds(towns, rounds) ?? [],
    [towns, rounds],
  )
  // Opening a row lower down closes the one above it, which shifts the page:
  // keep the newly opened panel in view (jsdom has no scrollIntoView).
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <div className="board__guesses" ref={ref}>
      <div className="map-wrap">
        <RecapMap bounds={bounds} results={results} basemap={basemap} />
      </div>
      <ol className="board__guess-list">
        {results.map((r, i) => (
          <li key={i} className="board__guess">
            <span>
              {scoreEmoji(r.score, dateKey)} {r.town.name}, {r.town.stateCode}
              {r.hinted && ' · 💡 hint'}
            </span>
            <span className="board__guess-pts">
              {formatDistance(r.distanceMeters)} ·{' '}
              {r.score.toLocaleString('en-US')} pts
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** A medal for the podium, a bullet otherwise. */
function medal(rank: number): string {
  if (rank === 1) return '🥇'
  if (rank === 2) return '🥈'
  if (rank === 3) return '🥉'
  return '•'
}
