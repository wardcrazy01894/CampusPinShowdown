// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  PROMO_DONE_KEY,
  PROMO_URL,
  isPromoDone,
  markPromoDone,
  shouldShowPromo,
} from './promo'
import { isPromoTest } from './devmode'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('promo done flag', () => {
  it('is not done on a fresh device and done for good once marked', () => {
    expect(isPromoDone()).toBe(false)
    markPromoDone()
    expect(isPromoDone()).toBe(true)
    expect(localStorage.getItem(PROMO_DONE_KEY)).toBeTruthy()
  })

  it('is not done when storage cannot be read (the card is unobtrusive)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(isPromoDone()).toBe(false)
  })

  it('does not throw when storage cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => markPromoDone()).not.toThrow()
  })
})

describe('shouldShowPromo', () => {
  it('shows until the player has clicked or dismissed it', () => {
    expect(shouldShowPromo({ done: false, forced: false })).toBe(true)
    expect(shouldShowPromo({ done: true, forced: false })).toBe(false)
  })

  it('the ?promo dev flag shows it regardless', () => {
    expect(shouldShowPromo({ done: true, forced: true })).toBe(true)
  })
})

describe('isPromoTest', () => {
  it('is true only with ?promo', () => {
    expect(isPromoTest('')).toBe(false)
    expect(isPromoTest('?celebrate')).toBe(false)
    expect(isPromoTest('?promo')).toBe(true)
    expect(isPromoTest('?reset&promo')).toBe(true)
  })
})

describe('PROMO_URL', () => {
  it('points at WhereHePlay over https', () => {
    expect(new URL(PROMO_URL).origin).toBe('https://whereheplay.com')
  })
})
