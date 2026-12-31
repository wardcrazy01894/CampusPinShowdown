/**
 * CrossPromo — the WhereHePlay link on the results screen. Results draws it
 * twice: `compact` as a slim strip right under the score, and full-size under
 * the share card. A thin shell: whether it shows is decided by Results with
 * lib/promo.ts; this only draws it. Styled in index.css (`.promo*`).
 *
 * It is one big link (new tab, so the results are still here when the player
 * comes back), with a small ✕ beside the link — a sibling, not a child: a
 * button inside a link is invalid HTML.
 */

import { PROMO_URL } from '../lib/promo'

export interface CrossPromoProps {
  /** The player followed the link. */
  onFollow: () => void
  /** The player hid it (the ✕). */
  onDismiss: () => void
  /** The slim one-line strip (under the score) instead of the full card. */
  compact?: boolean
}

export function CrossPromo({
  onFollow,
  onDismiss,
  compact = false,
}: CrossPromoProps) {
  return (
    // A plain div, not an <aside>: it is drawn twice, and two landmarks with
    // one name are indistinguishable in a screen reader's landmark list.
    <div className={compact ? 'promo promo--compact' : 'promo'}>
      {/* noopener only (no noreferrer): WhereHePlay's analytics can then see
          that the visit came from here. */}
      <a
        href={PROMO_URL}
        target="_blank"
        rel="noopener"
        className="promo__link"
        onClick={onFollow}
        // Middle-click opens the link too, without a `click` event.
        onAuxClick={(e) => {
          if (e.button === 1) onFollow()
        }}
      >
        <span className="promo__icons" aria-hidden="true">
          🏈🏀
        </span>
        <span className="promo__text">
          <strong className="promo__title">
            Think you know where the pros played in college?
          </strong>
          <span className="promo__cta">
            Try today’s 5 questions on WhereHePlay{' '}
            <span aria-hidden="true">→</span>
          </span>
        </span>
      </a>
      <button
        type="button"
        className="promo__x"
        aria-label="Hide this"
        title="Hide this"
        onClick={onDismiss}
      >
        ✕
      </button>
    </div>
  )
}
