import { describe, expect, it } from 'vitest'
import { countByStatus, interviewRate } from './applications.js'

describe('domain rules', () => {
  it('counts every status, with zero for the empty ones', () => {
    expect(countByStatus(['Applied', 'Applied', 'Offer'])).toEqual({
      Wishlist: 0,
      Applied: 2,
      Interview: 0,
      Offer: 1,
      Rejected: 0,
    })
  })

  it('interview rate ignores Wishlist and is null before anything is sent', () => {
    expect(interviewRate(countByStatus(['Wishlist']))).toBeNull()
    expect(interviewRate(countByStatus(['Wishlist', 'Applied', 'Interview', 'Offer', 'Rejected']))).toBe(0.5)
  })
})
