/**
 * Cross-promo for WhereHePlay (the sibling "where did he play in college?"
 * game): a slim strip under the score and a card under the share card on the
 * results screen. Deliberately not a popup — it is there to be noticed in
 * passing, never to interrupt.
 *
 * It shows on every results screen until the player acts on it: following the
 * link or hiding it retires both on this device for good. The flag is its own
 * localStorage key, like the basemap preference — never part of the game
 * save, so signing out, `?reset` or a storage-version bump can't bring the
 * card back.
 */

/** Where the card sends people. */
export const PROMO_URL = 'https://whereheplay.com/'

export const PROMO_DONE_KEY = 'cps:promo:whereheplay'

/**
 * True once this device has followed or hidden the card. Unreadable storage
 * counts as not done: the card is quiet enough to simply stay.
 */
export function isPromoDone(): boolean {
  try {
    return localStorage.getItem(PROMO_DONE_KEY) !== null
  } catch {
    return false
  }
}

export function markPromoDone(): void {
  try {
    localStorage.setItem(PROMO_DONE_KEY, '1')
  } catch {
    // storage unavailable — the card just comes back next visit
  }
}

/** `forced` is the `?promo` dev flag (devmode.ts:isPromoTest). */
export function shouldShowPromo(o: {
  done: boolean
  forced: boolean
}): boolean {
  return o.forced || !o.done
}
