/**
 * Results — end-of-day summary + Wordle-style shareable string.
 *
 * Shows total score (x / 500), a per-round breakdown (town, distance, score),
 * current/best streak, and a "Copy result" button. Celebrates a strong finish
 * (confetti + cheer). On the OFFICIAL daily, detects the day rolling over under
 * an open tab and offers "Play today's puzzle" (a reload — day-advance is the
 * player's click, never automatic; see mode.ts:resolveSessionMode). A link to
 * WhereHePlay (CrossPromo, lib/promo.ts) sits under the score and under the
 * share card until the player follows or hides it.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { RoundResult } from '../types'
import { MAX_ROUND_SCORE, formatDistance, scoreEmoji } from '../lib/scoring'
import { buildShareString } from '../lib/share'
import { ROUNDS_PER_DAY, getDateKey, puzzleNumber } from '../lib/daily'
import { REGION } from '../lib/region'
import { log } from '../lib/log'
import { shouldCelebrate, countGreens } from '../lib/celebrate'
import { isCelebrateTest, isPromoTest } from '../lib/devmode'
import { fireConfetti } from '../lib/confetti'
import { playCheer } from '../lib/sound'
import { tierLabel } from '../lib/tiers'
import { schoolsLine, promptSchool } from '../lib/schools'
import { SchoolCard } from './SchoolCard'
import { RecapMap } from './RecapMap'
import { DEFAULT_BASEMAP, type Basemap } from '../lib/basemap'
import { BasemapToggle } from './BasemapToggle'
import { loadState } from '../lib/storage'
import {
  submitDailyScore,
  fetchLeaderboard,
  readStanding,
  refreshStanding,
  formatStanding,
  mergeStreak,
  type Standing,
} from '../lib/leaderboard'
import { Leaderboard } from './Leaderboard'
import { accountsEnabled, loadAccount } from '../lib/account'
import { roundsOf, submitClaim } from '../lib/sync'
import { tierStats, formatTierStats } from '../lib/stats'
import { isPromoDone, markPromoDone, shouldShowPromo } from '../lib/promo'
import { CrossPromo } from './CrossPromo'

/** Whether the leaderboard endpoint is configured at build time. */
const LEADERBOARD_ENABLED = Boolean(import.meta.env.VITE_LEADERBOARD_ENDPOINT)

export interface ResultsProps {
  dateKey: string
  /** Play bounds — the recap map's widest view. */
  bounds: [[number, number], [number, number]]
  results: RoundResult[]
  totalScore: number
  /** Hash of the lineup just played (progress.ts:lineupHash) — keys the
   *  leaderboard submission/cache so a changed-set replay adds its own row. */
  lineup: string
  streak: { current: number; best: number }
  /** True only for the official daily challenge — enables the rollover check
   *  and gates the leaderboard submission. */
  official: boolean
  /** Imagery for the recap map; defaults to DEFAULT_BASEMAP (satellite). */
  basemap?: Basemap
  /** When given, the worded basemap toggle is drawn on the recap map. */
  onBasemapChange?: (next: Basemap) => void
  /** Bumped by App when the player clicks the brand to go "home": the
   *  leaderboard closes and the recap map goes back to the whole day. */
  homeEpoch?: number
  /** True when signed in to an account (lib/account.ts). */
  signedIn?: boolean
  /** Opens the account dialog. When given and signed out, the streak line
   *  offers to keep the streak across devices. */
  onOpenAccount?: () => void
  /** Opens the in-app report form with a prefilled message; the school
   *  cards offer "Suggest a fix" when given. */
  onReport?: (message: string) => void
}

/**
 * The game's own absolute URL, for the share text. Uses the current origin +
 * Vite `base`, so it's correct on the project page and on a future custom
 * domain without hardcoding.
 */
function shareSiteUrl(): string {
  return window.location.origin + import.meta.env.BASE_URL
}

export function Results({
  dateKey,
  bounds,
  results,
  totalScore,
  lineup,
  streak,
  official,
  basemap = DEFAULT_BASEMAP,
  onBasemapChange,
  homeEpoch = 0,
  signedIn = false,
  onOpenAccount,
  onReport,
}: ResultsProps) {
  const [copied, setCopied] = useState(false)
  // Leaderboard standing: seed from any cached value (instant on reload), then
  // submit once on mount. Stays null when the leaderboard is off/unavailable,
  // in which case nothing renders — the feature never blocks the results.
  const [standing, setStanding] = useState<Standing | null>(() =>
    official ? readStanding(dateKey, lineup) : null,
  )
  // The viewer's BEST total for the day. The board is one row per device (its
  // best), so even a changed-set replayer has exactly one row to highlight;
  // every standing computation must speak in that best score.
  const [bestScore] = useState<number>(() => {
    if (!official) return totalScore
    const totals = loadState(REGION.id)
      .history.filter((h) => h.dateKey === dateKey)
      .map((h) => h.totalScore)
    return totals.length ? Math.max(...totals, totalScore) : totalScore
  })
  const [showBoard, setShowBoard] = useState(false)
  // Lifetime per-tier averages from the official history (today's record is
  // already in it by the time Results mounts). Empty for non-official modes
  // and until at least one tiered day exists.
  const [lifetime] = useState<string>(() =>
    official ? formatTierStats(tierStats(loadState(REGION.id).history)) : '',
  )
  // Shown streak = the larger of local and server, per field. The server
  // table starts empty the day the leaderboard turns on, and until the next
  // submit lands (which carries this device's streak) it misses any day a
  // submit failed (offline, outage), so "prefer server" would drop a real
  // 30-day streak to 1; the local count can't be inflated by anything but
  // playing, so the max is honest. (lib/leaderboard.ts: mergeStreak.)
  const shownStreak = mergeStreak(streak, standing?.streak)

  useEffect(() => {
    let live = true
    async function run() {
      const s = await submitDailyScore({
        dateKey,
        score: totalScore,
        lineup,
        official,
        // Signed in → the score is the account's; the rounds let its other
        // devices show this finished day (lib/sync.ts).
        token: loadAccount()?.token,
        rounds: roundsOf(results),
        // The local streak rides along so the server's count (the one the
        // board shows) can never fall behind it after a failed submit.
        streak: official
          ? submitClaim(loadState(REGION.id), loadAccount()?.username)
          : undefined,
      })
      if (!live || !s) return
      setStanding(s)
      // The cached standing is write-once, so refresh rank/total against a
      // fresh read so "Nth of Y" stays current as more players finish.
      // Rank the score the SERVER holds for this player: an account that also
      // finished on another device may have a higher one than this device.
      const mine = Math.max(bestScore, s.best ?? 0)
      const fresh = await fetchLeaderboard(dateKey, mine)
      if (live && fresh) setStanding(refreshStanding(s, fresh, mine))
    }
    // Best-effort: any failure leaves the cached standing in place.
    run().catch(() => {})
    return () => {
      live = false
    }
    // Submit once for this finished day; inputs are stable for a given render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Which round the recap map frames; null = the whole day. Tapping a row
  // toggles it.
  const [focus, setFocus] = useState<number | null>(null)
  // Which row's school card is open (one at a time; tapping a row's
  // "About …" toggles it). Separate from `focus` so reading about a school
  // never moves the map.
  const [about, setAbout] = useState<number | null>(null)
  // "Home" (the brand link in App) is this screen's summary: leave the
  // leaderboard and frame the whole day again. State adjusted during render,
  // like Game's syncEpoch — no effect, no extra paint.
  const [seenHome, setSeenHome] = useState(homeEpoch)
  if (seenHome !== homeEpoch) {
    setSeenHome(homeEpoch)
    setShowBoard(false)
    setFocus(null)
  }
  const mapWrapRef = useRef<HTMLDivElement | null>(null)
  function focusRound(i: number) {
    const next = focus === i ? null : i
    log.debug('Results', 'focus round', { round: next })
    setFocus(next)
    // On a phone the map sits above the rows — bring it back into view
    // (optional chaining: jsdom has no scrollIntoView).
    if (next !== null)
      mapWrapRef.current?.scrollIntoView?.({
        behavior: 'smooth',
        block: 'start',
      })
  }
  // Day rollover under an open tab — OFFICIAL sessions only: App freezes the
  // official mode across midnight (resolveSessionMode), so advancing is THIS
  // click; the reload re-resolves the mode fresh (and picks up any pending
  // deploy with it). Non-official modes keep their fixed or per-load seed
  // across a reload, so the button would be a lie there.
  const [rolled, setRolled] = useState(false)
  useEffect(() => {
    if (!official) return
    const check = () => setRolled(getDateKey(new Date()) !== dateKey)
    check()
    const t = setInterval(check, 30_000)
    return () => clearInterval(t)
    // official/dateKey are fixed for this mounted results screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Celebrate a strong finish (4+ greens or a total over 400): confetti + a
  // crowd cheer, once when the results screen first mounts. The ref guard makes
  // it fire exactly once even under StrictMode's dev double-mount.
  const celebratedRef = useRef(false)
  useEffect(() => {
    if (celebratedRef.current) return
    const forced = isCelebrateTest(window.location.search)
    if (!forced && !shouldCelebrate(results, totalScore)) return
    celebratedRef.current = true
    log.info('Results', 'celebrating strong finish', {
      greens: countGreens(results),
      totalScore,
    })
    const cancel = fireConfetti()
    playCheer()
    return cancel
    // Fire once on mount; results/totalScore are fixed for this finished day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // WhereHePlay link (lib/promo.ts), drawn twice — a slim strip under the
  // score and a card under the share card — until the player follows or hides
  // it. Following retires it for LATER visits only —
  // the card stays put so nothing jumps under the click.
  const [promo, setPromo] = useState(() =>
    shouldShowPromo({
      done: isPromoDone(),
      forced: isPromoTest(window.location.search),
    }),
  )
  function hidePromo() {
    markPromoDone()
    setPromo(false)
  }
  function followPromo() {
    log.info('Results', 'followed WhereHePlay link')
    markPromoDone()
  }

  const maxTotal = ROUNDS_PER_DAY * MAX_ROUND_SCORE
  // Compute once so the copied text and the preview below can never diverge.
  const shareText = buildShareString(
    dateKey,
    results,
    totalScore,
    shareSiteUrl(),
  )

  async function copy() {
    try {
      await navigator.clipboard.writeText(shareText)
      log.info('Results', 'copied share string')
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      // Clipboard blocked — no-op; the text is visible below anyway.
      log.warn('Results', 'clipboard copy failed', { error: String(e) })
    }
  }

  // Stable identity: the board's guesses map redraws when its towns change.
  const towns = useMemo(() => results.map((r) => r.town), [results])

  if (showBoard) {
    return (
      <Leaderboard
        dateKey={dateKey}
        yourScore={
          official ? Math.max(bestScore, standing?.best ?? 0) : undefined
        }
        yourStanding={standing}
        onClose={() => setShowBoard(false)}
        // The towns just played: rows played on the same lineup can open to
        // show that player's guesses.
        towns={towns}
        lineup={lineup}
        bounds={bounds}
        basemap={basemap}
      />
    )
  }

  return (
    // Styled in index.css (`.results*`, `.btn*`, `.page`).
    <section className="page results">
      <div className="results__hero">
        <h2 className="results__title">
          {rolled ? `Done for ${dateKey}!` : 'Done for today!'}{' '}
          <span className="results__num">#{puzzleNumber(dateKey)}</span>
        </h2>
        {rolled && (
          <button
            onClick={() => window.location.reload()}
            className="btn btn--go"
          >
            ▶ Play today’s puzzle
          </button>
        )}
        <p className="results__score">
          <span className="results__score-num">
            {totalScore.toLocaleString('en-US')}
          </span>{' '}
          <span className="results__score-max">
            / {maxTotal.toLocaleString('en-US')}
          </span>
        </p>
        {/* Decorative: the same number as a bar. */}
        <div className="results__meter" aria-hidden="true">
          <span
            style={{
              width: `${Math.min(100, Math.max(0, (totalScore / maxTotal) * 100))}%`,
            }}
          />
        </div>
        <p className="results__line">
          🔥 Streak {shownStreak.current} (best {shownStreak.best})
          {official && !signedIn && onOpenAccount && accountsEnabled() && (
            <>
              {' · '}
              <button
                type="button"
                onClick={onOpenAccount}
                className="text-link"
              >
                keep it on all your devices
              </button>
            </>
          )}
        </p>
        {standing && (
          <p className="results__line">
            {/* The standing is a link to the board (owner: "that should be a
              link"); the button below stays for players with no standing. */}
            <button
              type="button"
              onClick={() => setShowBoard(true)}
              className="text-link"
            >
              <span aria-hidden="true">🏆 </span>
              {formatStanding(standing)}
              <span aria-hidden="true"> ›</span>
            </button>
          </p>
        )}
        {lifetime && (
          <p className="results__lifetime">Lifetime by tier: {lifetime}</p>
        )}
      </div>

      {promo && (
        <CrossPromo compact onFollow={followPromo} onDismiss={hidePromo} />
      )}

      {/* Day recap: every round on one map. Never shown mid-day (it would
          answer the remaining rounds) — Results only mounts once finished. */}
      <p className="results__legend">
        <span style={{ color: '#2ecc71' }}>●</span> real town ·{' '}
        <span style={{ color: '#f4b400' }}>●</span> your guess · tap a row to
        zoom in
      </p>
      <div ref={mapWrapRef} style={{ scrollMarginTop: 8 }}>
        <div className="map-wrap">
          <RecapMap
            bounds={bounds}
            results={results}
            focus={focus}
            basemap={basemap}
          />
          {onBasemapChange && (
            <BasemapToggle basemap={basemap} onChange={onBasemapChange} />
          )}
        </div>
      </div>

      <ol className="results__rows">
        {results.map((r, i) => {
          const focused = focus === i
          return (
            <li key={`${i}-${r.town.id}`}>
              <button
                type="button"
                onClick={() => focusRound(i)}
                aria-pressed={focused}
                className="results__row"
              >
                <span className="results__badge">{i + 1}</span>
                <span className="results__row-text">
                  <span>
                    {scoreEmoji(r.score, dateKey)}{' '}
                    <strong>
                      {r.town.name}, {r.town.stateCode}
                    </strong>{' '}
                    — {formatDistance(r.distanceMeters)} ·{' '}
                    {r.score.toLocaleString('en-US')} pts{' '}
                    <span className="results__row-tier">
                      {tierLabel(r.town.difficulty)}
                      {r.hinted && ' · 💡 hint'}
                    </span>
                  </span>
                  <span className="results__row-schools">
                    {schoolsLine(r.town.schools)}
                  </span>
                </span>
              </button>
              {/* A sibling of the row button, not a child: nested buttons are
                invalid HTML, and the row itself zooms the recap map. */}
              <button
                type="button"
                className="results__about"
                aria-expanded={about === i}
                onClick={() => setAbout(about === i ? null : i)}
              >
                <span aria-hidden="true">ℹ️ </span>
                About {promptSchool(r.town)} {about === i ? '▴' : '▾'}
              </button>
              {about === i && (
                <SchoolCard
                  school={promptSchool(r.town)}
                  onSuggest={onReport}
                />
              )}
            </li>
          )
        })}
      </ol>

      <div className="results__actions">
        <button onClick={copy} className="btn btn--primary">
          {copied ? 'Copied!' : 'Copy result'}
        </button>
        {LEADERBOARD_ENABLED && (
          <button onClick={() => setShowBoard(true)} className="btn btn--ghost">
            🏆 View leaderboard
          </button>
        )}
      </div>

      <pre className="results__share">{shareText}</pre>

      {promo && <CrossPromo onFollow={followPromo} onDismiss={hidePromo} />}
    </section>
  )
}
