// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import {
  render,
  cleanup,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react'
import { resetSchoolFactsCache } from '../lib/schoolFacts'
import { Results } from './Results'
import { REGION } from '../lib/region'
import { saveState, STORAGE_VERSION } from '../lib/storage'
import type { RoundResult, Town } from '../types'

const town = (name: string, st: string): Town => ({
  id: `${name.toLowerCase()}-${st.toLowerCase()}`,
  name,
  state: st,
  stateCode: st,
  schools: ['U'],
  lat: 40,
  lng: -90,
  difficulty: 'easy',
  source: 'manual',
  attribution: 't',
})
const r = (
  name: string,
  st: string,
  score: number,
  meters: number,
): RoundResult => ({
  town: town(name, st),
  guess: { lat: 0, lng: 0 },
  distanceMeters: meters,
  score,
})
const results = [
  r('Ann Arbor', 'MI', 100, 5_000),
  { ...r('Athens', 'GA', 81, 100_000), hinted: true },
  r('Boulder', 'CO', 46, 300_000),
  r('Oxford', 'OH', 26, 500_000),
  r('Gambier', 'OH', 0, 3_000_000),
]

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Results', () => {
  it('shows the total, streak, per-town breakdown and the share card', () => {
    render(
      <Results
        dateKey="2026-10-30"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 2, best: 9 }}
        official={false}
      />,
    )
    expect(screen.getByText('253')).toBeTruthy()
    expect(screen.getByText(/Streak 2 \(best 9\)/)).toBeTruthy()
    expect(screen.getByText('Ann Arbor, MI')).toBeTruthy()
    expect(screen.queryByText(/Lifetime by tier/)).toBeNull() // non-official
    expect(screen.getByText(/62 mi/)).toBeTruthy()
    const pre = document.querySelector('pre')!
    expect(pre.textContent).toContain('📍 CampusPin Showdown #2')
    expect(pre.textContent).toContain('2026-10-30 · 253/500')
    // #2: the 100 is a 🏆; the last round scored 0, which is a 🍤.
    expect(pre.textContent).toContain('🏆🟩🟧🟧🍤')
    expect(pre.textContent).toContain(window.location.origin)
    expect(screen.getByRole('button', { name: 'Copy result' })).toBeTruthy()
  })

  it('shows lifetime per-tier averages from the official history', () => {
    saveState(REGION.id, {
      version: STORAGE_VERSION,
      history: [
        {
          dateKey: '2026-10-29',
          totalScore: 300,
          results: [
            { distanceMeters: 0, score: 100, difficulty: 'easy' },
            { distanceMeters: 0, score: 80, difficulty: 'easy' },
            { distanceMeters: 0, score: 60, difficulty: 'medium' },
            { distanceMeters: 0, score: 40, difficulty: 'medium' },
            { distanceMeters: 0, score: 20, difficulty: 'hard' },
          ],
        },
      ],
      streak: { current: 1, best: 1, lastPlayedDateKey: '2026-10-29' },
    })
    render(
      <Results
        dateKey="2026-10-30"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 2, best: 9 }}
        official
      />,
    )
    expect(
      screen.getByText(/Lifetime by tier: 🟢 90 · 🟡 50 · 🔴 20 avg · 1 day/),
    ).toBeTruthy()
  })

  it('shows the day recap: every round on one map, rows toggle focus', () => {
    const { container } = render(
      <Results
        dateKey="2026-10-30"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 2, best: 9 }}
        official={false}
      />,
    )
    // One recap map with a numbered marker per round, in play order.
    expect(container.querySelectorAll('.leaflet-map-pane')).toHaveLength(1)
    expect(
      [...container.querySelectorAll('.recap-marker')].map(
        (el) => el.textContent,
      ),
    ).toEqual(['1', '2', '3', '4', '5'])
    // Rows carry the schools line and act as focus toggles.
    const row = screen.getByRole('button', { name: /Athens, GA/ })
    expect(row.textContent).toContain('Home of U')
    expect(row.textContent).toContain('💡 hint') // a hinted round is marked
    expect(row.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(row)
    expect(row.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row)
    expect(row.getAttribute('aria-pressed')).toBe('false')
    // Focusing never duplicates layers: still exactly five markers.
    expect(container.querySelectorAll('.recap-marker')).toHaveLength(5)
  })

  it('offers "Play today’s puzzle" only on an official day that has rolled over', () => {
    const { unmount } = render(
      <Results
        dateKey="2020-01-01"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 0, best: 0 }}
        official
      />,
    )
    expect(screen.getByRole('button', { name: /Play today/ })).toBeTruthy()
    expect(screen.getByText(/Done for 2020-01-01!/)).toBeTruthy()
    unmount()
    render(
      <Results
        dateKey="2020-01-01"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 0, best: 0 }}
        official={false}
      />,
    )
    expect(screen.queryByRole('button', { name: /Play today/ })).toBeNull()
  })
})

describe('Results — school cards', () => {
  const file = {
    version: 1,
    generated: '2026-11-08',
    attribution: 'Wikipedia',
    rankingEdition: 2026,
    schools: [
      { school: 'U', wikipedia: 'U', funFact: 'U is a fine school indeed.' },
    ],
  }
  beforeEach(() => resetSchoolFactsCache())
  afterEach(() => vi.unstubAllGlobals())

  it('offers an "About <school>" toggle under each row that opens the card', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => file })),
    )
    render(
      <Results
        dateKey="2026-10-30"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 2, best: 9 }}
        official={false}
      />,
    )
    const toggles = screen.getAllByRole('button', { name: /About U/ })
    expect(toggles).toHaveLength(5)
    expect(toggles[0].getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/fine school/)).toBeNull()
    fireEvent.click(toggles[0])
    expect(toggles[0].getAttribute('aria-expanded')).toBe('true')
    await waitFor(() =>
      expect(screen.getAllByText(/fine school/)).toHaveLength(1),
    )
    // The toggle is not nested inside the row button (invalid HTML, and a
    // tap would also zoom the map).
    expect(toggles[0].closest('li')!.querySelector('button button')).toBeNull()
    fireEvent.click(toggles[0])
    expect(screen.queryByText(/fine school/)).toBeNull()
  })

  it('passes onReport to the opened card so a wrong fact can be flagged (issue #83)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => file })),
    )
    const onReport = vi.fn()
    render(
      <Results
        dateKey="2026-10-30"
        bounds={REGION.bounds}
        results={results}
        totalScore={253}
        lineup="abc123"
        streak={{ current: 2, best: 9 }}
        official={false}
        onReport={onReport}
      />,
    )
    fireEvent.click(screen.getAllByRole('button', { name: /About U/ })[0])
    fireEvent.click(
      await screen.findByRole('button', { name: /Suggest a fix/ }),
    )
    expect(onReport).toHaveBeenCalledWith('Something looks wrong about "U": ')
  })
})
