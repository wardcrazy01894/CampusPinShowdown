/**
 * SchoolCard — the "about this school" panel shown AFTER a guess: a hand-written
 * fun fact, a few stat lines (type + founded, enrollment, athletics, mascot,
 * U.S. News rank), notable alumni and a Wikipedia credit. Data comes from
 * public/schools.json (lib/schoolFacts.ts), fetched lazily on the first
 * reveal and shared by every card. Renders nothing until the row is known and
 * nothing at all when the school has no row or the file fails to load — the
 * game never depends on it. Used on the reveal (Game) and under each results
 * row (Results). With `onSuggest` it ends with a "Suggest a fix" button that
 * opens the report form prefilled with the school. `preview` (the school
 * search) is the same card, but it always renders once the load settles:
 * "No stats…" + the suggest button for a school with no row, "Couldn’t
 * load…" when the file failed. Structure pinned by SchoolCard.render.test.tsx; CSS in
 * index.css (.school-card).
 */

import { useEffect, useState } from 'react'
import type { SchoolsFile } from '../types'
import {
  factChips,
  findSchoolFacts,
  loadSchoolFacts,
  wikipediaUrl,
} from '../lib/schoolFacts'
import { factCheckMessage } from '../lib/report'

export interface SchoolCardProps {
  /** The round's prompt school (schools.ts:promptSchool) — the row key. */
  school: string
  /** Open the in-app report form with this prefilled message. When given, the
   *  card offers "Something wrong? Suggest a fix". */
  onSuggest?: (message: string) => void
  /** The school search: always render once loaded (see the file header). */
  preview?: boolean
}

export function SchoolCard({ school, onSuggest, preview }: SchoolCardProps) {
  const [file, setFile] = useState<SchoolsFile | null>(null)
  // Distinguishes "still loading" from "loaded, nothing to show" (preview).
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let live = true
    loadSchoolFacts().then((f) => {
      if (!live) return
      setFile(f)
      setLoaded(true)
    })
    return () => {
      live = false
    }
  }, [])

  const facts = findSchoolFacts(file, school)
  if (!file || !facts) {
    // After a guess the card is an extra: no facts → nothing. In the search
    // the player asked for it, so say what happened.
    if (!preview || !loaded) return null
    return (
      <aside className="school-card" aria-label={`About ${school}`}>
        <p className="school-card__alumni">
          {file
            ? 'No stats for this school yet.'
            : 'Couldn’t load the stats — try again in a moment.'}
        </p>
        {/* Nothing shown (failed load) → nothing to correct. */}
        {file && onSuggest && <Suggest school={school} onSuggest={onSuggest} />}
      </aside>
    )
  }
  const chips = factChips(facts, file.rankingEdition)
  const alumni = facts.alumni ?? []

  return (
    <aside className="school-card" aria-label={`About ${school}`}>
      <p className="school-card__fact">
        <span aria-hidden="true">✨ </span>
        {facts.funFact}
      </p>
      {chips.length > 0 && (
        <ul className="school-card__stats">
          {chips.map((c) => (
            <li key={c.icon}>
              <span aria-hidden="true">{c.icon} </span>
              {c.text}
            </li>
          ))}
        </ul>
      )}
      {alumni.length > 0 && (
        <p className="school-card__alumni">
          <span aria-hidden="true">🌟 </span>
          <strong>Notable alumni:</strong> {alumni.join(' · ')}
        </p>
      )}
      <p className="school-card__credit">
        Stats via{' '}
        <a
          href={wikipediaUrl(facts.wikipedia)}
          target="_blank"
          rel="noopener noreferrer"
        >
          Wikipedia
        </a>{' '}
        (CC BY-SA 4.0)
      </p>
      {onSuggest && <Suggest school={school} onSuggest={onSuggest} />}
    </aside>
  )
}

function Suggest({
  school,
  onSuggest,
}: {
  school: string
  onSuggest: (message: string) => void
}) {
  return (
    <p className="school-card__suggest">
      Something wrong?{' '}
      <button type="button" onClick={() => onSuggest(factCheckMessage(school))}>
        Suggest a fix
      </button>
    </p>
  )
}
