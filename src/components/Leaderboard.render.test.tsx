// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'

const { fetchLeaderboard } = vi.hoisted(() => ({
  fetchLeaderboard: vi.fn(async () => ({ total: 4, scores: [480, 420, 420] })),
}))
vi.mock('../lib/leaderboard', async (importActual) => ({
  ...(await importActual<typeof import('../lib/leaderboard')>()),
  fetchLeaderboard,
}))

import { Leaderboard } from './Leaderboard'
import { lineupHash } from '../lib/progress'
import { REGION } from '../lib/region'
import type { Town } from '../types'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('ranks the board (ties share a rank), highlights the viewer, shows the off-list standing', async () => {
  const onClose = vi.fn()
  render(
    <Leaderboard
      dateKey="2026-10-29"
      yourScore={300}
      yourStanding={{ rank: 4, total: 4 }}
      onClose={onClose}
    />,
  )
  expect(await screen.findByText(/4 players today/)).toBeTruthy()
  // The viewer's score rides along so the server can rank it (issue #74).
  expect(fetchLeaderboard).toHaveBeenCalledWith('2026-10-29', 300)
  expect(screen.getByText(/🥇 1st/)).toBeTruthy()
  expect(screen.getAllByText(/🥈 2nd/)).toHaveLength(2) // tie at 420
  // Viewer's 300 is below the returned window → separate standing line.
  expect(screen.getByText(/You placed 4th of 4 · 300 pts/)).toBeTruthy()
  expect(screen.getByText(/Showing the top 3 of 4/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /back/ }))
  expect(onClose).toHaveBeenCalled()
})

it('does not flag a stranger’s equal score as "you" when the submit failed', async () => {
  render(
    <Leaderboard
      dateKey="2026-10-29"
      yourScore={420}
      yourStanding={null}
      onClose={() => {}}
    />,
  )
  await screen.findByText(/4 players today/)
  expect(screen.queryByText(/· you/)).toBeNull()
})

it('shows a streak of 2 or more next to the name, and none below that', async () => {
  fetchLeaderboard.mockResolvedValueOnce({
    total: 3,
    scores: [480, 420, 300],
    names: ['Spicy Al', '', 'Day One'],
    streaks: [12, 2, 1],
  } as never)
  render(<Leaderboard dateKey="2026-10-29" onClose={() => {}} />)
  const al = (await screen.findByText(/Spicy Al/)).closest('li')!
  expect(al.querySelector('.board__who')!.textContent).toContain('🔥12')
  // An anonymous row has no name, but still shows its streak.
  const rows = document.querySelectorAll('.board__row')
  expect(rows[1].textContent).toContain('🔥2')
  // A first day is not a streak yet.
  expect(rows[2].textContent).not.toContain('🔥')
})

it('shows a friendly empty state when there is no board', async () => {
  fetchLeaderboard.mockResolvedValueOnce(null as never)
  render(<Leaderboard dateKey="2026-10-29" onClose={() => {}} />)
  expect(await screen.findByText(/No scores yet today/)).toBeTruthy()
})

// ---- Guesses: a row opens to show what that player pinned -----------------

const TOWNS: Town[] = [
  'Lubbock',
  'Columbia',
  'Jonesboro',
  'Hampton',
  'Duluth',
].map((name, i) => ({
  id: name.toLowerCase(),
  name,
  state: 'S',
  stateCode: 'ST',
  schools: ['U'],
  lat: 40 + i,
  lng: -90 - i,
  difficulty: 'easy',
  source: 'manual',
  attribution: 't',
}))
const LINEUP = lineupHash(TOWNS)
/** Five pins right on the towns, with the given points; round 4 hinted. */
const pins = (pts: number[]) =>
  pts.map((p, i) => [40 + i, -90 - i, p, i === 3 ? 1 : 0])

function mountBoard(data: Record<string, unknown>) {
  fetchLeaderboard.mockResolvedValueOnce(data as never)
  return render(
    <Leaderboard
      dateKey="2026-12-30"
      towns={TOWNS}
      lineup={LINEUP}
      bounds={REGION.bounds}
      onClose={() => {}}
    />,
  )
}

it('a row with guesses opens to show that player’s rounds and a map; one open at a time', async () => {
  mountBoard({
    total: 2,
    scores: [480, 420],
    names: ['Spicy Al', ''],
    rounds: [pins([100, 100, 100, 80, 100]), pins([100, 100, 100, 20, 100])],
    lineups: [LINEUP, LINEUP],
  })
  const al = await screen.findByRole('button', { name: /Spicy Al/ })
  expect(al.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector('.board__guesses')).toBeNull()

  fireEvent.click(al)
  expect(al.getAttribute('aria-expanded')).toBe('true')
  const panel = document.querySelector('.board__guesses')!
  expect(panel.querySelectorAll('.board__guess')).toHaveLength(5)
  expect(panel.textContent).toContain('Lubbock, ST')
  expect(panel.textContent).toContain('100 pts')
  expect(panel.textContent).toContain('80 pts')
  expect(panel.textContent).toContain('💡') // round 4 used the hint
  expect(panel.querySelector('.leaflet-container')).not.toBeNull()

  // Opening the other row closes this one.
  const other = screen.getAllByRole('button', { expanded: false })[0]
  fireEvent.click(other)
  expect(al.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelectorAll('.board__guesses')).toHaveLength(1)
  expect(document.querySelector('.board__guesses')!.textContent).toContain(
    '20 pts',
  )
  // And clicking it again closes it.
  fireEvent.click(other)
  expect(document.querySelector('.board__guesses')).toBeNull()
})

it('a row is not openable without guesses, on another lineup, or with bad data', async () => {
  mountBoard({
    total: 4,
    scores: [480, 470, 460, 450],
    names: ['A', 'B', 'C', 'D'],
    rounds: [
      null, // predates stored rounds
      pins([100, 100, 100, 70, 100]), // a different set of towns
      pins([100, 100, 100, 60]), // four rounds
      pins([100, 100, 100, 50, 100]), // fine
    ],
    lineups: [LINEUP, 'other', LINEUP, LINEUP],
  })
  await screen.findByText(/4 players today/)
  expect(screen.queryByRole('button', { name: /· A/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /· B/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /· C/ })).toBeNull()
  expect(screen.getByRole('button', { name: /· D/ })).toBeTruthy()
})

it('nothing is openable when the viewer’s own towns are not given', async () => {
  fetchLeaderboard.mockResolvedValueOnce({
    total: 1,
    scores: [480],
    names: ['A'],
    rounds: [pins([100, 100, 100, 80, 100])],
    lineups: [LINEUP],
  } as never)
  render(<Leaderboard dateKey="2026-12-30" onClose={() => {}} />)
  await screen.findByText(/1 player today/)
  expect(screen.queryByRole('button', { name: /· A/ })).toBeNull()
})
