import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { promptSchool } from './schools'
import { factChips, previewAlumni } from './schoolFacts'
import {
  ALUMNI_BLOCKLIST,
  BLOCKED_ROLE,
  isBlockedAlumnus,
} from '../../scripts/build-schools-lib.mjs'
import type { TownsFile, SchoolsFile, SchoolFacts } from '../types'

/**
 * Dataset guard: public/schools.json ships to every player and is the only
 * source for the post-guess school card. Keep a bad rebuild (or a hand edit)
 * from reaching main — envelope, one row per prompt school, sane fields.
 */
const url = new URL('../../public/schools.json', import.meta.url)
const file: SchoolsFile | null = existsSync(url)
  ? (JSON.parse(readFileSync(url, 'utf8')) as SchoolsFile)
  : null
const towns = (
  JSON.parse(
    readFileSync(new URL('../../public/towns.json', import.meta.url), 'utf8'),
  ) as TownsFile
).towns
const wanted = [...new Set(towns.map(promptSchool))]

describe('public/schools.json', () => {
  it('exists and has the expected envelope', () => {
    expect(file, 'run `npm run build-schools`').not.toBeNull()
    expect(file!.version).toBe(1)
    expect(file!.generated).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(file!.attribution).toMatch(/Wikipedia/)
    expect(file!.rankingEdition).toBeGreaterThanOrEqual(2026)
    expect(Array.isArray(file!.schools)).toBe(true)
  })

  it('has exactly one row for every prompt school, sorted by school, and no strays', () => {
    const names = file!.schools.map((s) => s.school)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual([...wanted].sort())
    expect(names).toEqual([...names].sort())
  })

  it('every row has a Wikipedia title and a fun fact of sane length', () => {
    for (const s of file!.schools) {
      expect(s.wikipedia, s.school).toMatch(/\S/)
      expect(s.funFact.length, s.school).toBeGreaterThanOrEqual(20)
      expect(s.funFact.length, s.school).toBeLessThanOrEqual(320)
    }
  })

  it('numeric fields are plausible when present', () => {
    for (const s of file!.schools) {
      if (s.founded !== undefined) {
        expect(s.founded, s.school).toBeGreaterThanOrEqual(1600)
        expect(s.founded, s.school).toBeLessThanOrEqual(2026)
      }
      if (s.undergrad !== undefined) {
        expect(s.undergrad, s.school).toBeGreaterThan(100)
        expect(s.undergrad, s.school).toBeLessThan(200_000)
      }
      if (s.postgrad !== undefined) {
        expect(s.postgrad, s.school).toBeGreaterThanOrEqual(0)
        expect(s.postgrad, s.school).toBeLessThan(60_000)
      }
      if (s.ranking) {
        expect(s.ranking.rank, s.school).toBeGreaterThanOrEqual(1)
        expect(s.ranking.rank, s.school).toBeLessThanOrEqual(500)
        expect(
          [
            'National Universities',
            'National Liberal Arts Colleges',
            'Regional Universities',
            'Regional Colleges',
            'Regional',
          ],
          s.school,
        ).toContain(s.ranking.list)
      }
      if (s.type) expect(['Public', 'Private'], s.school).toContain(s.type)
      if (s.alumni) {
        expect(s.alumni.length, s.school).toBeLessThanOrEqual(5)
        for (const a of s.alumni) expect(a, s.school).toMatch(/\S/)
      }
    }
  })

  it('athletics, nickname and mascot are short, recognisable values (a parser miss would show here)', () => {
    for (const s of file!.schools) {
      if (s.division)
        expect(s.division, s.school).toMatch(
          /^(NCAA Division (I|II|III)( FBS| FCS)?|NAIA|NJCAA|USCAA|NCCAA)$/,
        )
      if (s.conference) {
        const c = s.conference
        expect(c, `${s.school}: ${c}`).toMatch(/^[A-Z0-9][\w .&'’-]{2,39}$/)
        expect(c, `${s.school}: ${c}`).not.toMatch(
          /^(NCAA|NAIA|Division|Div|FBS|FCS|Conference|CC|independent)$/i,
        )
        expect(c, `${s.school}: ${c}`).not.toMatch(
          /\b(Athletic|Collegiate|and|of|the)$/,
        )
      }
      if (s.nickname)
        expect(
          s.nickname.length,
          `${s.school}: ${s.nickname}`,
        ).toBeLessThanOrEqual(40)
      if (s.mascot)
        expect(s.mascot.length, `${s.school}: ${s.mascot}`).toBeLessThanOrEqual(
          60,
        )
    }
  })

  it('alumni entries are short "Name (role)" strings and never blocklisted people', () => {
    for (const s of file!.schools) {
      for (const a of s.alumni ?? []) {
        expect(a.length, `${s.school}: ${a}`).toBeLessThanOrEqual(90)
        const name = a.replace(/\s*\([^)]*\)$/, '')
        const role = a.match(/\(([^)]*)\)$/)?.[1]
        expect(name, `${s.school}: ${a}`).toMatch(/^[^()]+$/)
        expect(ALUMNI_BLOCKLIST.has(name), `${s.school}: ${a}`).toBe(false)
        expect(isBlockedAlumnus(name, role ?? ''), `${s.school}: ${a}`).toBe(
          false,
        )
        expect(a, `${s.school}: ${a}`).not.toMatch(BLOCKED_ROLE)
        if (role) {
          expect(role.length, `${s.school}: ${a}`).toBeLessThanOrEqual(44)
          // No truncation artefacts: dangling function words, fragments, digits.
          expect(role, `${s.school}: ${a}`).not.toMatch(
            /\b(of|the|in|and|or|for|to|from|by|with|New|United)$/,
          )
          expect(role, `${s.school}: ${a}`).toMatch(/^[A-Za-z]/)
          expect(role, `${s.school}: ${a}`).not.toMatch(/\d|\(|\)/)
        }
      }
    }
  })

  it('no leftover wikitext markup in any text field', () => {
    for (const s of file!.schools) {
      for (const v of [
        s.mascot,
        s.nickname,
        s.division,
        s.conference,
        ...(s.alumni ?? []),
      ]) {
        if (v)
          expect(v, `${s.school}: ${v}`).not.toMatch(
            /[[\]{}<>|]|&nbsp;|&amp;|<ref/,
          )
      }
    }
  })

  it('most rows carry the headline stats (a parser regression would show here)', () => {
    const n = file!.schools.length
    const have = (k: keyof SchoolFacts) =>
      file!.schools.filter((s) => s[k] !== undefined).length
    const enrollment = file!.schools.filter(
      (s) => s.undergrad !== undefined || s.students !== undefined,
    ).length
    expect(enrollment).toBeGreaterThan(n * 0.95)
    expect(have('undergrad')).toBeGreaterThan(n * 0.75)
    expect(have('division')).toBeGreaterThan(n * 0.9)
    expect(have('mascot')).toBeGreaterThan(n * 0.7)
    expect(have('alumni')).toBeGreaterThan(n * 0.8)
    expect(have('founded')).toBeGreaterThan(n * 0.95)
  })

  it("Michigan's first notable alumnus is Spicy Al (owner request, #50)", () => {
    const mich = file!.schools.find(
      (s) => s.school === 'University of Michigan',
    )
    expect(mich?.alumni?.[0]).toBe('Spicy Al (all around great guy)')
    const seed = JSON.parse(
      readFileSync(
        new URL('../../data/schools-seed.json', import.meta.url),
        'utf8',
      ),
    ) as { school: string; alumni?: string[] }[]
    // In the seed too, so `npm run build-schools` keeps it.
    expect(
      seed.find((s) => s.school === 'University of Michigan')?.alumni?.[0],
    ).toBe('Spicy Al (all around great guy)')
  })
})

/**
 * The school search previews a school MID-ROUND, so nothing the preview
 * prints may give the round's answer away (SchoolCard `preview`).
 */
describe('public/schools.json — the search preview never names the town or state', () => {
  it('no preview line contains the town, the state, or a word built on the state ("Texans")', () => {
    const leaks: string[] = []
    for (const town of towns) {
      const school = promptSchool(town)
      const row = file!.schools.find((s) => s.school === school)
      if (!row) continue
      const text = [
        ...factChips(row, file!.rankingEdition, { preview: true }).map(
          (c) => c.text,
        ),
        ...previewAlumni(row),
      ]
        .join(' | ')
        .toLowerCase()
      // The state minus its last letter also catches "Texans", "Floridian",
      // "Oklahoman" — the nickname and conference chips are dropped for that
      // reason, and this keeps a mascot from bringing one back.
      const banned = [town.name, town.state, town.state.slice(0, -1)]
      for (const word of banned) {
        if (!word) continue
        const w = word.toLowerCase()
        // A word the school's own name already says is no secret.
        if (school.toLowerCase().includes(w)) continue
        if (text.includes(w)) leaks.push(`${school}: "${word}" in "${text}"`)
      }
      if (/[()]/.test(previewAlumni(row).join('')))
        leaks.push(`${school}: unstripped alumni descriptor`)
    }
    expect(leaks).toEqual([])
  })
})
