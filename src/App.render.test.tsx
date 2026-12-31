// @vitest-environment jsdom
import { promptSchool } from './lib/schools'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import {
  render,
  cleanup,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react'
import { App, OVERLAY_Z_INDEX } from './App'
import type { Town, TownsFile } from './types'

const town = (
  name: string,
  st: string,
  state: string,
  difficulty: Town['difficulty'],
): Town => ({
  id: `${name.toLowerCase().replace(/\s+/g, '-')}-${st.toLowerCase()}`,
  name,
  state,
  stateCode: st,
  schools: [`University of ${name}`],
  lat: 40,
  lng: -90,
  difficulty,
  source: 'manual',
  attribution: 't',
})

const FILE: TownsFile = {
  version: 1,
  region: 'usa',
  attribution: 'Town coordinates © test',
  towns: [
    town('Ann Arbor', 'MI', 'Michigan', 'easy'),
    town('Athens', 'GA', 'Georgia', 'easy'),
    town('Boulder', 'CO', 'Colorado', 'easy'),
    town('Oxford', 'OH', 'Ohio', 'medium'),
    town('Boone', 'NC', 'North Carolina', 'medium'),
    town('Gambier', 'OH', 'Ohio', 'hard'),
    town('Grinnell', 'IA', 'Iowa', 'hard'),
  ],
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => FILE })),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App', () => {
  it('loads the dataset and starts round 1 with the state withheld', async () => {
    render(<App />)
    expect(await screen.findByText(/Round 1 of 5/)).toBeTruthy()
    const h2 = screen.getByRole('heading', { level: 2 })
    expect(h2.textContent).toMatch(/^Where is University of [A-Za-z ]+\?$/)
    // The prompt is the school; neither the town nor the state may show.
    for (const t of FILE.towns) {
      expect(h2.textContent).not.toContain(t.state)
      expect(h2.textContent).not.toContain(`is ${t.name}?`)
    }
  })

  it('credits the idea in the footer and shows the map attribution', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    expect(
      screen.getByText('Idea courtesy of good friend Garret B.'),
    ).toBeTruthy()
    // The studio credit is the last line of the footer, below the idea credit.
    const credit = screen.getByRole('link', {
      name: 'A Spicy Al Software Solution',
    })
    expect(credit.getAttribute('href')).toBe('https://spicyals.com')
    expect(credit.closest('footer')?.lastElementChild).toBe(
      credit.parentElement,
    )
    expect(screen.getByText(/Town coordinates © test/)).toBeTruthy()
    // (Leaflet's own attribution control renders a second NASA GIBS link.)
    expect(
      screen.getAllByRole('link', { name: 'NASA GIBS' }).length,
    ).toBeGreaterThan(0)
  })

  it('shows the self-hosted "Listed on All the Dles" badge in the footer', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const img = screen.getByAltText('Listed on All the Dles')
    // Self-hosted on purpose: no per-visit request to a third-party domain.
    expect(img.getAttribute('src')).toMatch(/^\/?all-the-dles-badge\.svg$/)
    const link = img.closest('a')
    expect(link?.getAttribute('href')).toBe('https://allthedles.com/')
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('rel')).toBe('noreferrer')
    const footer = link?.closest('footer')
    expect(footer).toBeTruthy()
    // The studio credit stays the last line, below the badge.
    expect(footer?.lastElementChild?.textContent).toBe(
      'A Spicy Al Software Solution',
    )
  })

  it('shows a failure message when the dataset cannot be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
    )
    render(<App />)
    expect(await screen.findByText(/Failed to load/)).toBeTruthy()
  })
})

describe('App — seed change never shows the previous seed’s towns', () => {
  // Review finding on PR #2: picks were set in an effect, but <Game> is keyed
  // on the seed and remounted on the render BEFORE that effect ran, so a
  // rollover (or ?date change) mounted the new day with the OLD towns baked
  // into Game's state. The seed is driven by ?date= here; a midnight rollover
  // takes the same path through resolveMode → selectionSeed.
  it('mounts the new day with the new day’s towns on the same render', async () => {
    const { selectDailyTowns } = await import('./lib/daily')
    window.history.replaceState({}, '', '/?date=2026-11-01')
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const day1 = selectDailyTowns(FILE.towns, 'usa:2026-11-01')[0]
    const day2 = selectDailyTowns(FILE.towns, 'usa:2026-11-02')[0]
    expect(day1.id).not.toBe(day2.id)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      `Where is ${promptSchool(day1)}?`,
    )
    // Change the day and force a re-render via an unrelated interaction (the
    // mute toggle) — exactly what a tab left open past midnight experiences.
    window.history.replaceState({}, '', '/?date=2026-11-02')
    fireEvent.click(
      screen.getByRole('button', { name: /Mute sounds|Unmute sounds/ }),
    )
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      `Where is ${promptSchool(day2)}?`,
    )
    window.history.replaceState({}, '', '/')
  })

  it('offers the school search mid-round too — it names schools, never the town being asked', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const asked = screen
      .getByRole('heading', { level: 2 })
      .textContent!.replace(/^Where is (.+)\?$/, '$1')
    fireEvent.click(
      screen.getByRole('button', { name: /is my school in the game/ }),
    )
    // Type the very school the round is asking about.
    fireEvent.change(screen.getByLabelText('Search schools'), {
      target: { value: asked },
    })
    const overlayEl = screen
      .getByLabelText('Search schools')
      .closest('div[style]') as HTMLElement
    expect(overlayEl.textContent).toContain('In the game')
    // Its town and state — the answer — are nowhere in the search.
    const town = FILE.towns.find((t) => t.schools.includes(asked))!
    expect(overlayEl.textContent).not.toContain(`${town.name},`)
    expect(overlayEl.textContent).not.toContain(town.state)
    expect(overlayEl.textContent).not.toContain(town.stateCode)
    // The round underneath is untouched.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText(/Round 1 of 5/)).toBeTruthy()
  })

  it('keeps a seat for the school search on the slim phone header', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const icon = screen.getByRole('button', {
      name: 'Is my school in the game?',
    })
    expect(icon.classList.contains('icon-button--compact')).toBe(true)
    fireEvent.click(icon)
    expect(screen.getByLabelText('Search schools')).toBeTruthy()
  })

  it('opens the school search as an overlay over the results', async () => {
    const { dailyLineup, getDateKey } = await import('./lib/daily')
    const { saveState, STORAGE_VERSION } = await import('./lib/storage')
    const today = getDateKey(new Date())
    // The app's own lineup for a calendar day (WITH the recency cooldown) —
    // a saved game whose towns differ from it is discarded as stale, so the
    // bare selectDailyTowns pick stopped resuming on 2026-11-10.
    const towns = dailyLineup(FILE.towns, 'usa', today)
    saveState('usa', {
      version: STORAGE_VERSION,
      history: [],
      streak: { current: 1, best: 1, lastPlayedDateKey: today },
      current: {
        dateKey: today,
        towns,
        roundIndex: 4,
        // Modest scores: a strong finish would fire confetti + a cheer, which
        // jsdom has no canvas/audio for.
        results: towns.map((t) => ({
          town: t,
          guess: { lat: t.lat + 3, lng: t.lng },
          distanceMeters: 330_000,
          score: 42,
        })),
        phase: 'finished',
      },
    })
    render(<App />)
    await screen.findByText(/Done for today!/)
    fireEvent.click(
      await screen.findByRole('button', { name: /is my school in the game/ }),
    )
    expect(screen.getByLabelText('Search schools')).toBeTruthy()
    // The results are still in the DOM underneath the overlay.
    expect(screen.getByText(/Done for today!/)).toBeTruthy()
    // Leaflet's zoom control / attribution sit at z-index 1000; the overlay
    // must be above them or the hidden map's "+" takes the tap.
    expect(OVERLAY_Z_INDEX).toBeGreaterThan(1000)
    const overlayEl = screen
      .getByLabelText('Search schools')
      .closest('div[style]')!
    expect(Number((overlayEl as HTMLElement).style.zIndex)).toBe(
      OVERLAY_Z_INDEX,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByLabelText('Search schools')).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: /is my school in the game/ }),
    )
    fireEvent.click(screen.getByRole('button', { name: '← back' }))
    expect(screen.queryByLabelText('Search schools')).toBeNull()
  })

  it('starts on satellite, offers a labelled "night lights" button on the map, and remembers the choice', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const credit = () =>
      document.querySelector('.leaflet-control-attribution')?.textContent ?? ''
    await waitFor(() => expect(credit()).toContain('EOX'))
    // No cryptic header icon any more — a worded button on the map itself.
    expect(
      screen.queryByRole('button', { name: /Switch to .* map/ }),
    ).toBeNull()
    const toggle = screen.getByRole('button', { name: /night lights/i })
    expect(toggle.closest('.map-wrap')).toBeTruthy()

    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: /satellite/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /night lights/i })).toBeNull()
    await waitFor(() => expect(credit()).toContain('NASA'))
    expect(localStorage.getItem('cps:basemap')).toBe('night')
    // The footer repeats both credits. It is in the DOM mid-round but hidden
    // by CSS (the licence-bearing credit is the map's attribution control,
    // asserted above); it shows on the results screen.
    expect(document.querySelector('footer')?.textContent).toContain(
      'EOX IT Services GmbH',
    )

    // A fresh mount honours the saved preference.
    cleanup()
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    expect(screen.getByRole('button', { name: /satellite/i })).toBeTruthy()
    await waitFor(() => expect(credit()).toContain('NASA'))
  })
})

describe('App — flags play mode on <main> so phones can slim the header', () => {
  it('marks main `is-playing` while a round is open, and not once finished', async () => {
    const { dailyLineup, getDateKey } = await import('./lib/daily')
    const { saveState, STORAGE_VERSION } = await import('./lib/storage')
    const { unmount } = render(<App />)
    await screen.findByText(/Round 1 of 5/)
    expect(screen.getByRole('main').classList.contains('is-playing')).toBe(true)
    unmount()
    cleanup()
    const today = getDateKey(new Date())
    // Must be the cooldown-aware lineup the app computes, or the save is stale.
    const towns = dailyLineup(FILE.towns, 'usa', today)
    saveState('usa', {
      version: STORAGE_VERSION,
      history: [],
      streak: { current: 1, best: 1, lastPlayedDateKey: today },
      current: {
        dateKey: today,
        towns,
        roundIndex: 4,
        // Modest scores: a strong finish fires confetti, whose animation
        // frame outlives the test and blows up on jsdom's canvas-less
        // context (CI caught exactly that with 5 × 100 here).
        results: towns.map((t) => ({
          town: t,
          guess: { lat: t.lat + 3, lng: t.lng },
          distanceMeters: 330_000,
          score: 42,
        })),
        phase: 'finished',
      },
    })
    render(<App />)
    await screen.findByText(/Done for today!/)
    expect(screen.getByRole('main').classList.contains('is-playing')).toBe(
      false,
    )
  })
})

describe('App — the bug report stays reachable while the phone header is slim', () => {
  // On phones `is-playing` hides the header links (and with them the worded
  // "report a bug" link). A player with a broken round must still be able to
  // report it, so the header also carries a 🐛 icon button that opens the
  // same form (CSS shows it only on phones during play).
  it('has an icon button in the header that opens the bug report', async () => {
    render(<App />)
    await screen.findByText(/Round 1 of 5/)
    const icon = screen.getByRole('button', { name: 'Report a bug' })
    expect(icon.closest('.site-header__inner')).toBeTruthy()
    expect(icon.classList.contains('icon-button--compact')).toBe(true)
    fireEvent.click(icon)
    expect(
      screen.getByRole('heading', { level: 2, name: '🐛 Report a bug' }),
    ).toBeTruthy()
  })
})

describe('App — a wrong school fact can be flagged from the school card (issue #83)', () => {
  it('opens the report form prefilled with the school from a results row’s card', async () => {
    const { dailyLineup, getDateKey } = await import('./lib/daily')
    const { saveState, STORAGE_VERSION } = await import('./lib/storage')
    const { resetSchoolFactsCache } = await import('./lib/schoolFacts')
    resetSchoolFactsCache()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          String(url).includes('schools.json')
            ? {
                version: 1,
                generated: '2026-12-31',
                attribution: 'Wikipedia',
                rankingEdition: 2026,
                schools: FILE.towns.map((t) => ({
                  school: t.schools[0],
                  wikipedia: t.schools[0],
                  funFact: `A fact about ${t.name}.`,
                })),
              }
            : FILE,
      })),
    )
    const today = getDateKey(new Date())
    const towns = dailyLineup(FILE.towns, 'usa', today)
    saveState('usa', {
      version: STORAGE_VERSION,
      history: [],
      streak: { current: 1, best: 1, lastPlayedDateKey: today },
      current: {
        dateKey: today,
        towns,
        roundIndex: 4,
        results: towns.map((t) => ({
          town: t,
          guess: { lat: t.lat + 3, lng: t.lng },
          distanceMeters: 330_000,
          score: 42,
        })),
        phase: 'finished',
      },
    })
    render(<App />)
    await screen.findByText(/Done for today!/)
    const school = promptSchool(towns[0])
    fireEvent.click(
      screen.getAllByRole('button', { name: new RegExp(`About ${school}`) })[0],
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Suggest a fix' }),
    )
    expect(
      screen.getByRole('heading', { level: 2, name: '🐛 Report a bug' }),
    ).toBeTruthy()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      `Something looks wrong about "${school}": `,
    )
    resetSchoolFactsCache()
  })
})
