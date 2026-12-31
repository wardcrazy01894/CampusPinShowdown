/**
 * Game — orchestrates the 5-round daily flow for the selected towns.
 *
 * Flow per round:
 *   1. Show the town NAME + its school(s). The STATE is withheld. phase = 'guessing'.
 *   2. Player places a pin on <MapGuess/> and hits "Submit guess".
 *   3. Compute distance+score, phase = 'revealed': MapGuess shows truth + line,
 *      and the state is finally shown.
 *   4. After the last round, phase = 'finished' → render <Results/>.
 *
 * Persistence: resume today's in-progress (or finished) game from localStorage;
 * persist on every transition; update the streak when the day finishes. A
 * finished game stays in `current` on purpose (see storage.ts).
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { GameState, Guess, Town, RoundResult } from '../types'
import { MapGuess } from './MapGuess'
import { DEFAULT_BASEMAP, type Basemap } from '../lib/basemap'
import { BasemapToggle } from './BasemapToggle'
import { Results } from './Results'
import { SchoolCard } from './SchoolCard'
import {
  scoreGuess,
  formatDistance,
  totalScore,
  HINT_PENALTY,
} from '../lib/scoring'
import { playScoreSound } from '../lib/sound'
import { log } from '../lib/log'
import { loadState, saveState, STORAGE_VERSION } from '../lib/storage'
import { resolveInitialGame } from '../lib/resume'
import { lineupHash, liveStreak, recordCompletion } from '../lib/progress'
import { schoolsLine, promptSchool } from '../lib/schools'
import { revealTag } from '../lib/easterEgg'
import { hintRegion, hintText } from '../lib/hintRegions'
import { tierLabel } from '../lib/tiers'
import { coverInsets } from '../lib/mapBounds'

export interface GameProps {
  /** Storage namespace — the official daily or an isolated dev mode (mode.ts). */
  storageId: string
  /** Calendar date key (YYYY-MM-DD). */
  dateKey: string
  /** Map play bounds, [[south, west], [north, east]]. */
  bounds: [[number, number], [number, number]]
  /** The 5 towns selected for today (from selectDailyTowns). */
  towns: Town[]
  /** True only for the official daily challenge. */
  official: boolean
  /** Called with the phase on mount and every transition (App switches
   *  between the play layout and the results layout on it). */
  onPhaseChange?: (phase: GameState['phase']) => void
  /** Imagery for the maps; defaults to DEFAULT_BASEMAP (satellite). */
  basemap?: Basemap
  /** When given, a worded toggle is drawn on each map (App owns the state). */
  onBasemapChange?: (next: Basemap) => void
  /** Bumped by App when account sync (lib/sync.ts) changed the save under
   *  this mounted game — the streak is re-read from storage. (A REPLACED game
   *  remounts instead: App changes the key.) */
  syncEpoch?: number
  /** Bumped by App when the player clicks the brand to go "home"; passed to
   *  Results, which leaves the leaderboard for its summary. */
  homeEpoch?: number
  /** True when signed in to an account. */
  signedIn?: boolean
  /** Opens the account dialog; Results offers it to a signed-out player. */
  onOpenAccount?: () => void
  /** Opens the in-app report form with a prefilled message; the school
   *  cards (reveal and results) offer "Suggest a fix" when given. */
  onReport?: (message: string) => void
}

export function Game({
  storageId,
  dateKey,
  bounds,
  towns,
  official,
  onPhaseChange,
  basemap = DEFAULT_BASEMAP,
  onBasemapChange,
  syncEpoch = 0,
  homeEpoch = 0,
  signedIn = false,
  onOpenAccount,
  onReport,
}: GameProps) {
  // One read of saved state at mount, shared by both the game + streak init.
  const [initial] = useState(() => loadState(storageId))
  const [game, setGame] = useState<GameState>(() =>
    resolveInitialGame(initial.current, dateKey, towns),
  )
  // Resuming mid-reveal (reload after submit, before "Next round"): restore
  // the submitted pin so the map frames guess + truth + line, not truth alone.
  const [guess, setGuess] = useState<Guess | null>(() =>
    game.phase === 'revealed'
      ? (game.results[game.results.length - 1]?.guess ?? null)
      : null,
  )
  const [streak, setStreak] = useState(initial.streak)
  // Account sync wrote a new streak to storage while this game is mounted:
  // adopt it (state adjusted during render — no effect, no extra paint).
  const [seenEpoch, setSeenEpoch] = useState(syncEpoch)
  if (seenEpoch !== syncEpoch) {
    setSeenEpoch(syncEpoch)
    setStreak(loadState(storageId).streak)
  }

  useEffect(() => {
    onPhaseChange?.(game.phase)
  }, [game.phase, onPhaseChange])

  useEffect(() => {
    const resumed = game.phase !== 'guessing' || game.results.length > 0
    log.info('Game', resumed ? 'resumed today’s game' : 'started new game', {
      dateKey,
      round: game.roundIndex + 1,
      phase: game.phase,
    })
    // Log once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const currentTown = game.towns[game.roundIndex]
  const lastResult: RoundResult | undefined =
    game.results[game.results.length - 1]
  const total = totalScore(game.results)
  const isLastRound = game.roundIndex === game.towns.length - 1
  // The run the player walks in with — the reason to finish today. Official
  // daily only (dev modes keep their own, meaningless, streak), and only a
  // run that is still alive (progress.ts:liveStreak).
  const run = official ? liveStreak(streak, game.dateKey) : 0
  const countedToday = streak.lastPlayedDateKey === game.dateKey
  // Spelled out before the first guess; a compact 🔥 N in the round row after
  // that, so the prompt card stays short over the map.
  const atStart = game.roundIndex === 0 && game.phase === 'guessing'

  /** Persist the game; on finalize, also record the day + bump the streak. */
  function persist(next: GameState, finalize = false) {
    const p = loadState(storageId)
    let history = p.history
    let st = p.streak
    if (finalize) {
      // Each distinct (date, lineup) completion is its own record; the streak
      // bumps once per calendar date. See progress.ts:recordCompletion.
      const folded = recordCompletion(p.history, p.streak, {
        dateKey: next.dateKey,
        lineup: lineupHash(next.towns),
        totalScore: totalScore(next.results),
        results: next.results.map((r) => ({
          distanceMeters: r.distanceMeters,
          score: r.score,
          difficulty: r.town.difficulty,
        })),
      })
      history = folded.history
      st = folded.streak
      setStreak(st)
    }
    saveState(storageId, {
      // Keep whatever else the save carries (e.g. `owner`, lib/sync.ts).
      ...p,
      version: STORAGE_VERSION,
      current: next,
      history,
      streak: st,
    })
  }

  /** Reveal the REGION (3–6 neighbouring states, never the one state) for
   *  this round; costs HINT_PENALTY on submit. Persisted immediately so a
   *  reload keeps both the hint and the penalty. */
  function revealHint() {
    if (game.phase !== 'guessing' || game.hintUsed) return
    // Log the REGION, never the town: the round is still open and info logs
    // print to the console.
    log.info('Game', 'hint used', {
      round: game.roundIndex + 1,
      region: hintRegion(currentTown.stateCode).name,
    })
    const next: GameState = { ...game, hintUsed: true }
    setGame(next)
    persist(next)
  }

  function submitGuess() {
    if (game.phase !== 'guessing' || !guess) return
    const hinted = !!game.hintUsed
    const { distanceMeters, score } = scoreGuess(currentTown, guess, { hinted })
    log.info('Game', 'guess submitted', {
      round: game.roundIndex + 1,
      town: currentTown.id,
      distanceMeters: Math.round(distanceMeters),
      score,
      hinted,
    })
    playScoreSound(score)
    const result: RoundResult = {
      town: currentTown,
      guess,
      distanceMeters,
      score,
      ...(hinted ? { hinted: true } : {}),
    }
    const next: GameState = {
      ...game,
      results: [...game.results, result],
      phase: 'revealed',
    }
    setGame(next)
    persist(next)
  }

  function advance() {
    if (game.phase !== 'revealed') return
    if (isLastRound) {
      const next: GameState = { ...game, phase: 'finished' }
      log.info('Game', 'day finished', { dateKey, totalScore: total })
      setGame(next)
      persist(next, true)
    } else {
      const next: GameState = {
        ...game,
        roundIndex: game.roundIndex + 1,
        phase: 'guessing',
        hintUsed: false,
      }
      setGuess(null)
      setGame(next)
      persist(next)
    }
  }

  const revealed = game.phase === 'revealed'
  // Hooks must run unconditionally, so this sits above the finished-return.
  // Memoised so MapGuess's reveal effect (keyed on this object) runs once per
  // reveal, not on every Game re-render (which would re-fitBounds under the
  // player while they pan around the reveal).
  const reveal = useMemo(
    () =>
      revealed && lastResult
        ? { town: lastResult.town, distanceMeters: lastResult.distanceMeters }
        : null,
    [revealed, lastResult],
  )

  // The prompt card and the action bar float OVER the map; the reveal fit
  // needs to know how much of the map they hide. Measured lazily at fit
  // time, after the commit (0 if a layout ever stacks them instead).
  const promptRef = useRef<HTMLDivElement | null>(null)
  const mapWrapRef = useRef<HTMLDivElement | null>(null)
  const actionsRef = useRef<HTMLDivElement | null>(null)
  function viewInsets() {
    const wrap = mapWrapRef.current
    if (!wrap) return { top: 0, bottom: 0 }
    const covers = [promptRef.current, actionsRef.current]
      .filter((el): el is HTMLDivElement => el != null)
      .map((el) => el.getBoundingClientRect())
    return coverInsets(wrap.getBoundingClientRect(), covers)
  }

  if (game.phase === 'finished') {
    return (
      <Results
        dateKey={game.dateKey}
        bounds={bounds}
        lineup={lineupHash(game.towns)}
        results={game.results}
        totalScore={total}
        streak={streak}
        basemap={basemap}
        onBasemapChange={onBasemapChange}
        official={official}
        homeEpoch={homeEpoch}
        signedIn={signedIn}
        onOpenAccount={onOpenAccount}
        onReport={onReport}
      />
    )
  }

  return (
    // `.play` / `.play__prompt` / `.play__actions`: the stylesheet (index.css)
    // makes the map fill the screen below the header and floats these two
    // bars over it, at every width. Structure pinned by Game.render.test.tsx.
    <section className="play">
      <div className="play__prompt" ref={promptRef}>
        <div className="play__round">
          <span>
            Round {game.roundIndex + 1} of {game.towns.length}{' '}
            {/* Tier up front sets expectations; it says nothing about the town. */}
            <span style={tierBadge}>{tierLabel(currentTown.difficulty)}</span>
          </span>
          {run > 0 && !atStart && (
            <span
              // role="img": a bare span may not carry an accessible name.
              role="img"
              title={`${run}-day streak`}
              aria-label={`${run}-day streak`}
            >
              🔥 {run}
            </span>
          )}
          <span>Score {total.toLocaleString('en-US')}</span>
        </div>
        {run > 0 && atStart && (
          <p className="play__streak">
            {countedToday
              ? `🔥 ${run}-day streak`
              : `🔥 ${run}-day streak — finish today to make it ${run + 1}`}
          </p>
        )}

        {/* The prompt is the SCHOOL; the town is the answer and is withheld until
          the guess is in (owner rule: "ask where Michigan is, then tell me
          it's Ann Arbor"). */}
        {revealed ? (
          <>
            <h2 className="play__question">
              {currentTown.name}, {currentTown.state}
              {revealTag(currentTown) && (
                // Only after the reveal — never a hint. See lib/easterEgg.ts.
                <span style={{ marginLeft: 8, fontSize: 16, color: '#ffcb05' }}>
                  {revealTag(currentTown)}
                </span>
              )}
            </h2>
            <p className="play__sub">{schoolsLine(currentTown.schools)}</p>
            {/* Fun fact + stats for the school just asked about. Only after the
              reveal: the fact names the town. Fetched lazily on first use. */}
            <SchoolCard
              school={promptSchool(currentTown)}
              onSuggest={onReport}
            />
          </>
        ) : (
          <>
            <h2 className="play__question">
              Where is {promptSchool(currentTown)}?
            </h2>
            <p className="play__sub">
              Pin the town it calls home.
              {/* Hint: the state is withheld by design (PLAN §Game loop); the
                player can buy the REGION for HINT_PENALTY points this round. */}{' '}
              {game.hintUsed ? (
                <span style={{ color: '#ffcb05' }}>
                  💡 It’s in {hintText(currentTown.stateCode)} · −{HINT_PENALTY}{' '}
                  pts
                </span>
              ) : (
                <button type="button" onClick={revealHint} style={hintButton}>
                  💡 Reveal the region (−{HINT_PENALTY} pts)
                </button>
              )}
            </p>
          </>
        )}
        <p className="play__help">
          {revealed
            ? 'The green marker is the real town.'
            : 'Tap the map where you think it is, then submit.'}
        </p>
      </div>

      <div className="map-wrap" ref={mapWrapRef}>
        <MapGuess
          bounds={bounds}
          guess={guess}
          onGuessChange={setGuess}
          locked={revealed}
          resetViewKey={game.roundIndex}
          reveal={reveal}
          basemap={basemap}
          viewInsets={viewInsets}
        />
        {onBasemapChange && (
          <BasemapToggle basemap={basemap} onChange={onBasemapChange} />
        )}
      </div>

      {revealed && lastResult ? (
        <div className="play__actions" ref={actionsRef}>
          <p className="play__result">
            <strong>{formatDistance(lastResult.distanceMeters)}</strong> away ·{' '}
            <strong>{lastResult.score.toLocaleString('en-US')}</strong> pts
            {lastResult.hinted && (
              <span style={{ opacity: 0.7 }}>
                {' '}
                · 💡 hint used (−{HINT_PENALTY})
              </span>
            )}
          </p>
          <button onClick={advance} style={primaryButton}>
            {isLastRound ? 'See results' : 'Next round'}
          </button>
        </div>
      ) : (
        <div className="play__actions" ref={actionsRef}>
          <button
            onClick={submitGuess}
            disabled={!guess}
            style={{ ...primaryButton, opacity: guess ? 1 : 0.5 }}
          >
            Submit guess
          </button>
        </div>
      )}
    </section>
  )
}

const hintButton: CSSProperties = {
  background: 'transparent',
  border: '1px solid rgba(255,203,5,0.5)',
  borderRadius: 999,
  color: '#ffcb05',
  cursor: 'pointer',
  font: 'inherit',
  fontSize: 13,
  padding: '2px 10px',
}

const tierBadge: CSSProperties = {
  marginLeft: 6,
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 13,
  background: 'rgba(255,255,255,0.08)',
}

const primaryButton: CSSProperties = {
  padding: '10px 16px',
  fontSize: 16,
  fontWeight: 600,
  borderRadius: 8,
  border: 'none',
  background: '#f4b400',
  color: '#0f1720',
  cursor: 'pointer',
}
