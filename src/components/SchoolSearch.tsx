/**
 * SchoolSearch — "is my school in the game?" Type a school, see whether it is
 * in the dataset. A miss offers to request it — via the in-app report form
 * when `onRequest` is given, else a prefilled GitHub issue. A match opens a
 * PREVIEW of the school: the whole school card (fun fact, stats, alumni,
 * Wikipedia link); with `onRequest` it ends with "Something wrong? Suggest a
 * fix".
 *
 * The LIST shows school names only — never a town or a state, which are the
 * answer to a round (lib/search.ts) — so App offers it on every screen. An
 * opened preview can name the town (owner decision, 2026-12-31: the full card
 * is worth more than guarding a spoiler the player has to ask for); the intro
 * line says so.
 */

import { useEffect, useState, type CSSProperties } from 'react'
import type { Town } from '../types'
import { searchSchools, schoolCount } from '../lib/search'
import { SchoolCard } from './SchoolCard'
import { addTownRequestMessage, bugReportUrl } from '../lib/report'

/** Matches listed before "…and N more". */
const SHOWN = 12

export function SchoolSearch({
  towns,
  onClose,
  onRequest,
}: {
  towns: Town[]
  onClose: () => void
  /** Open the in-app report form prefilled — an "add this school" request
   *  on a miss, a correction from a match's preview. Without it the request
   *  is a prefilled GitHub issue link and previews have no correction button. */
  onRequest?: (message: string) => void
}) {
  const [query, setQuery] = useState('')
  // The match whose preview is open (one at a time); a new search closes it.
  const [open, setOpen] = useState<string | null>(null)
  // Escape closes the overlay (it has no backdrop to click).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const matches = searchSchools(towns, query)
  const active = query.trim().length >= 2
  const requestMessage = addTownRequestMessage(query)
  const requestUrl = bugReportUrl({}, requestMessage)
  const total = schoolCount(towns)

  return (
    <main style={{ padding: 16, maxWidth: 560, margin: '0 auto' }}>
      <button onClick={onClose} style={linkButton}>
        ← back
      </button>

      <h2 style={{ margin: '8px 0 4px' }}>Is my school in the game?</h2>
      <p style={{ marginTop: 0, opacity: 0.75 }}>
        Type a school’s name. {total.toLocaleString('en-US')}{' '}
        {total === 1 ? 'school' : 'schools'} so far. The list never says where a
        school is — a preview can give its town away.
      </p>

      <input
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(null)
        }}
        placeholder="e.g. Purdue"
        aria-label="Search schools"
        style={{
          width: '100%',
          padding: '8px 10px',
          borderRadius: 8,
          background: '#0b1118',
          color: 'var(--fg)',
          border: '1px solid #2a3543',
          // 16px: iOS Safari zooms the page on focus for anything smaller.
          fontSize: 16,
          marginBottom: 8,
        }}
      />

      {active &&
        (matches.length > 0 ? (
          <>
            <p style={{ color: '#2ecc71', fontWeight: 700 }}>✓ In the game:</p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {matches.slice(0, SHOWN).map((school) => (
                <li key={school} style={matchItem}>
                  <button
                    type="button"
                    aria-expanded={open === school}
                    onClick={() => setOpen(open === school ? null : school)}
                    style={matchRow}
                  >
                    <span>{school}</span>
                    <span style={previewHint}>
                      preview{' '}
                      <span aria-hidden="true">
                        {open === school ? '▴' : '▾'}
                      </span>
                    </span>
                  </button>
                  {open === school && (
                    <div style={previewBox}>
                      <SchoolCard
                        school={school}
                        preview
                        onSuggest={onRequest}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {matches.length > SHOWN && (
              <p style={{ opacity: 0.6, fontSize: 13 }}>
                …and {matches.length - SHOWN} more. Keep typing to narrow it
                down.
              </p>
            )}
          </>
        ) : (
          <>
            <p style={{ color: '#e67e22', fontWeight: 600, marginBottom: 6 }}>
              Not in the game (yet).
            </p>
            <p style={{ marginTop: 0, opacity: 0.7, fontSize: 13 }}>
              This looks up the school’s name, not its town — try the school if
              you typed a town.
            </p>
            {onRequest ? (
              <button
                type="button"
                onClick={() => onRequest(requestMessage)}
                style={{ ...requestLink, border: 'none', cursor: 'pointer' }}
              >
                + Request to add it
              </button>
            ) : (
              <a
                href={requestUrl}
                target="_blank"
                rel="noreferrer"
                style={requestLink}
              >
                + Request to add it
              </a>
            )}
          </>
        ))}
    </main>
  )
}

const linkButton: CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: '#7fb2ff',
  cursor: 'pointer',
  padding: 0,
  font: 'inherit',
}

const requestLink: CSSProperties = {
  display: 'inline-block',
  padding: '8px 14px',
  fontSize: 15,
  fontWeight: 600,
  borderRadius: 8,
  background: '#f4b400',
  color: '#0f1720',
  textDecoration: 'none',
  marginBottom: 8,
}

const matchItem: CSSProperties = {
  background: '#11202e',
  border: '1px solid #1d2b3a',
  borderRadius: 8,
  marginBottom: 6,
}

const matchRow: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  background: 'transparent',
  border: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
}

const previewHint: CSSProperties = {
  flex: 'none',
  color: '#7fb2ff',
  fontSize: 13,
}

const previewBox: CSSProperties = {
  padding: '0 10px 8px',
}
