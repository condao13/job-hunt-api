/**
 * Business rules shared with the React app (same names, same behaviour), as plain functions:
 * no NestJS, no database. They are the easiest code to unit-test.
 */

export const STATUSES = ['Wishlist', 'Applied', 'Interview', 'Offer', 'Rejected'] as const
export type Status = (typeof STATUSES)[number]

export function countByStatus(statuses: readonly Status[]): Record<Status, number> {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>
  for (const status of statuses) counts[status] += 1
  return counts
}

/** Share of sent applications (all but Wishlist) that reached Interview or Offer; null if none sent. */
export function interviewRate(counts: Record<Status, number>): number | null {
  const sent = counts.Applied + counts.Interview + counts.Offer + counts.Rejected
  if (sent === 0) return null
  return (counts.Interview + counts.Offer) / sent
}
