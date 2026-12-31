/**
 * Dataset search helpers — used by the "is my school in the game?" lookup.
 * Pure and unit-tested; the React component is a thin shell over these.
 *
 * The search is over SCHOOL NAMES only, and returns school names only. The
 * town and state are the answer to a round, so they are neither matched on
 * nor returned: that is what lets the lookup be offered on every screen,
 * mid-round included (owner: "type a school and see if it's in the game,
 * shouldn't be a spoiler"). Nicknames ("Wolverines") aren't in the data and
 * don't match.
 */

import type { Town } from '../types'

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * The form names and queries are COMPARED in: normalized, with two spellings
 * players actually type smoothed over (issue #69 — a player asked for
 * "University of North Carolina at Wilmington" while the game had it without
 * the "at"):
 *   - the whole word "at" is dropped from both sides, so it is optional;
 *   - the whole word "unc" reads as "university of north carolina", and the
 *     campus initialisms (UNCW, UNCA, UNCG, UNCP, UNCC) as their full names.
 * Whole words only: "seattle" keeps its "at".
 */
const UNC = 'university of north carolina'
/** Whole-word shorthands → the words they stand for. */
const SHORTHAND: Record<string, string> = {
  unc: UNC,
  unca: `${UNC} asheville`,
  uncc: `${UNC} charlotte`,
  uncg: `${UNC} greensboro`,
  uncp: `${UNC} pembroke`,
  uncw: `${UNC} wilmington`,
}
const matchKey = (s: string) =>
  normalize(s)
    .split(' ')
    .filter((w) => w !== 'at')
    .map((w) => SHORTHAND[w] ?? w)
    .join(' ')

/** Every distinct school in the dataset (first spelling wins). */
function allSchools(towns: Town[]): Map<string, string> {
  const byKey = new Map<string, string>()
  for (const t of towns)
    for (const school of t.schools) {
      const key = normalize(school)
      if (key && !byKey.has(key)) byKey.set(key, school)
    }
  return byKey
}

/** How many distinct schools the dataset has. */
export function schoolCount(towns: Town[]): number {
  return allSchools(towns).size
}

/**
 * Every school whose name contains the query, ranked: names that START with
 * it first, then by how early the match occurs, then alphabetically. Returns
 * [] for <2-char queries. "at" and "UNC" are read loosely (matchKey). Not capped — the caller decides how many to show.
 */
export function searchSchools(towns: Town[], query: string): string[] {
  const q = matchKey(query)
  if (q.length < 2) return []
  const hits: Array<{ school: string; idx: number }> = []
  for (const school of allSchools(towns).values()) {
    const idx = matchKey(school).indexOf(q)
    if (idx !== -1) hits.push({ school, idx })
  }
  hits.sort((a, b) => a.idx - b.idx || a.school.localeCompare(b.school))
  return hits.map((h) => h.school)
}
