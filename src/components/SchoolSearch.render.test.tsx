// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { SchoolSearch } from './SchoolSearch'
import { resetSchoolFactsCache } from '../lib/schoolFacts'
import type { Town } from '../types'

const town = (
  name: string,
  stateCode: string,
  state: string,
  schools: string[],
): Town => ({
  id: `${name}-${stateCode}`.toLowerCase().replace(/\s+/g, '-'),
  name,
  state,
  stateCode,
  schools,
  lat: 42.28,
  lng: -83.74,
  difficulty: 'easy',
  source: 'manual',
  attribution: 't',
})

const towns: Town[] = [
  town('Ann Arbor', 'MI', 'Michigan', ['University of Michigan']),
  town('West Lafayette', 'IN', 'Indiana', ['Purdue University']),
]

afterEach(cleanup)

const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('Search schools'), {
    target: { value },
  })

describe('SchoolSearch', () => {
  it('says a school is in the game — without ever showing its town or state', () => {
    const { container } = render(
      <SchoolSearch towns={towns} onClose={() => {}} />,
    )
    expect(screen.getByText(/2 schools so far/)).toBeTruthy()
    // The intro only promises what is still true: the LIST has no spoilers.
    expect(screen.getByText(/a preview can give its town away/)).toBeTruthy()
    search('purdue')
    expect(screen.getByText(/In the game/)).toBeTruthy()
    expect(screen.getByText('Purdue University')).toBeTruthy()
    // The town is the answer to a round: it must not be anywhere on screen.
    const text = container.textContent ?? ''
    for (const spoiler of ['Lafayette', 'Indiana', ', IN', 'Ann Arbor'])
      expect(text).not.toContain(spoiler)
  })

  it('does not find a school by typing its town', () => {
    render(<SchoolSearch towns={towns} onClose={() => {}} />)
    search('Ann Arbor')
    expect(screen.queryByText(/In the game/)).toBeNull()
    expect(screen.getByText(/Not in the game \(yet\)/)).toBeTruthy()
    // …and says why, so a town typed by habit isn't taken for a missing one.
    expect(screen.getByText(/school’s name, not its town/)).toBeTruthy()
  })

  it('offers a request link for a missing school', () => {
    render(<SchoolSearch towns={towns} onClose={() => {}} />)
    search('Alcorn State')
    expect(screen.getByText(/Not in the game \(yet\)/)).toBeTruthy()
    const link = screen.getByRole('link', {
      name: /Request to add it/,
    }) as HTMLAnchorElement
    expect(link.href).toContain(
      'github.com/wardcrazy01894/CampusPinShowdown/issues/new',
    )
    expect(decodeURIComponent(link.href)).toContain('Please add "Alcorn State"')
    expect(link.target).toBe('_blank')
  })

  it('says nothing until two characters are typed', () => {
    render(<SchoolSearch towns={towns} onClose={() => {}} />)
    search('p')
    expect(screen.queryByText(/In the game/)).toBeNull()
    expect(screen.queryByText(/Not in the game/)).toBeNull()
  })

  it('caps a long list and says to keep typing', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      town(`Town ${i}`, 'MI', 'Michigan', [`Test College ${i}`]),
    )
    render(<SchoolSearch towns={many} onClose={() => {}} />)
    search('test college')
    expect(screen.getAllByRole('listitem')).toHaveLength(12)
    expect(screen.getByText(/18 more/)).toBeTruthy()
  })
})

describe('SchoolSearch — in-app request', () => {
  it('opens the report form prefilled instead of a GitHub link when onRequest is given', () => {
    const onRequest = vi.fn()
    render(
      <SchoolSearch towns={towns} onClose={() => {}} onRequest={onRequest} />,
    )
    search('Alcorn State')
    fireEvent.click(screen.getByRole('button', { name: /Request to add it/ }))
    expect(onRequest).toHaveBeenCalledWith(
      'Please add "Alcorn State" to the game.',
    )
    expect(screen.queryByRole('link', { name: /Request to add it/ })).toBeNull()
  })

  it('closes on back and on Escape', () => {
    const onClose = vi.fn()
    render(<SchoolSearch towns={towns} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /back/ }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('SchoolSearch — preview a school that is in the game', () => {
  const file = {
    version: 1,
    generated: '2026-12-31',
    attribution: 'Wikipedia',
    rankingEdition: 2026,
    schools: [
      {
        school: 'Purdue University',
        wikipedia: 'Purdue University',
        funFact: 'It sits in West Lafayette, Indiana.',
        type: 'Public',
        founded: 1869,
        alumni: ['Neil Armstrong (astronaut)'],
      },
    ],
  }
  beforeEach(() => {
    resetSchoolFactsCache()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => file })),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('opens the school’s card from the row, with "suggest a fix" inside it — not on the bare name', async () => {
    const onRequest = vi.fn()
    render(
      <SchoolSearch towns={towns} onClose={() => {}} onRequest={onRequest} />,
    )
    search('purdue')
    // Nothing about mistakes beside the bare name.
    expect(
      screen.queryByRole('button', { name: /wrong|mistake|fix/i }),
    ).toBeNull()
    const row = screen.getByRole('button', { name: /Purdue University/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.textContent).toContain('preview')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    const card = await screen.findByRole('complementary', {
      name: 'About Purdue University',
    })
    expect(card.textContent).toContain('Public · founded 1869')
    expect(card.textContent).toContain('Neil Armstrong')
    fireEvent.click(screen.getByRole('button', { name: /Suggest a fix/ }))
    expect(onRequest).toHaveBeenCalledWith(
      'Something looks wrong about "Purdue University": ',
    )
    // The preview is the whole card (owner decision, 2026-12-31): fun fact,
    // alumni descriptions and the article link included.
    expect(card.textContent).toContain('It sits in West Lafayette, Indiana.')
    expect(card.textContent).toContain('Neil Armstrong (astronaut)')
    expect(card.querySelector('a[href*="wikipedia.org"]')).not.toBeNull()
    // The row toggles the preview shut again.
    fireEvent.click(row)
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('keeps one preview open at a time and closes it when the search changes', async () => {
    const two = [
      ...towns,
      town('Hammond', 'IN', 'Indiana', ['Purdue University Northwest']),
    ]
    render(<SchoolSearch towns={two} onClose={() => {}} />)
    search('purdue')
    fireEvent.click(
      screen.getByRole('button', { name: /^Purdue University\s*preview/ }),
    )
    await screen.findByRole('complementary', {
      name: 'About Purdue University',
    })
    fireEvent.click(
      screen.getByRole('button', { name: /Purdue University Northwest/ }),
    )
    await screen.findByRole('complementary', {
      name: 'About Purdue University Northwest',
    })
    expect(screen.getAllByRole('complementary')).toHaveLength(1)
    search('purdue u')
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})
