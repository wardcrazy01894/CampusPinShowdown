// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { Results } from './Results'
import { REGION } from '../lib/region'
import { PROMO_DONE_KEY, PROMO_URL, isPromoDone } from '../lib/promo'
import type { RoundResult, Town } from '../types'

const town = (name: string): Town => ({
  id: name.toLowerCase(),
  name,
  state: 'MI',
  stateCode: 'MI',
  schools: ['U'],
  lat: 40,
  lng: -90,
  difficulty: 'easy',
  source: 'manual',
  attribution: 't',
})
const results: RoundResult[] = ['A', 'B', 'C', 'D', 'E'].map((n) => ({
  town: town(n),
  guess: { lat: 0, lng: 0 },
  distanceMeters: 500_000,
  score: 26,
}))

function mount() {
  return render(
    <Results
      dateKey="2026-10-30"
      bounds={REGION.bounds}
      results={results}
      totalScore={130}
      lineup="abc123"
      streak={{ current: 1, best: 1 }}
      official={false}
    />,
  )
}
const promos = () => screen.queryAllByRole('link', { name: /pros played/i })

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('Results — WhereHePlay links', () => {
  it('shows twice in the page flow: by the score and by the share card', () => {
    mount()
    const [top, bottom] = promos()
    expect(promos()).toHaveLength(2)
    for (const link of [top, bottom]) {
      expect(link.getAttribute('href')).toBe(PROMO_URL)
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toContain('noopener')
      expect(link.textContent).toMatch(/5 questions/i)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    const after = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const hero = document.querySelector('.results__hero')!
    const map = document.querySelector('.map-wrap')!
    const share = document.querySelector('pre.results__share')!
    expect(after(hero, top)).toBe(true) // right under the score…
    expect(after(top, map)).toBe(true) // …and above the recap map
    expect(after(share, bottom)).toBe(true) // right under the share card
  })

  it('keeps showing on later visits until the player acts on it', () => {
    mount()
    cleanup()
    mount()
    expect(promos()).toHaveLength(2)
    expect(isPromoDone()).toBe(false)
  })

  it.each([0, 1])('the ✕ on either one (#%i) hides both, for good', (which) => {
    mount()
    const hides = screen.getAllByRole('button', { name: /hide this/i })
    expect(hides).toHaveLength(2) // one per placement
    fireEvent.click(hides[which])
    expect(promos()).toHaveLength(0)
    cleanup()
    mount()
    expect(promos()).toHaveLength(0)
  })

  it('is not a landmark: two same-named regions would be indistinguishable', () => {
    mount()
    expect(screen.queryAllByRole('complementary')).toHaveLength(0)
  })

  it('a middle-click (open in a new tab) also retires them', () => {
    mount()
    const link = promos()[1]
    link.addEventListener('auxclick', (e) => e.preventDefault())
    fireEvent(link, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(isPromoDone()).toBe(true)
  })

  it.each([0, 1])('following link #%i retires them later, not now', (which) => {
    mount()
    const link = promos()[which]
    link.addEventListener('click', (e) => e.preventDefault()) // jsdom: no nav
    fireEvent.click(link)
    expect(promos()).toHaveLength(2) // no layout jump under the click
    cleanup()
    mount()
    expect(promos()).toHaveLength(0)
  })

  it('?promo shows them even after they were retired', () => {
    localStorage.setItem(PROMO_DONE_KEY, '1')
    window.history.replaceState(null, '', '/?promo')
    mount()
    expect(promos()).toHaveLength(2)
  })
})
