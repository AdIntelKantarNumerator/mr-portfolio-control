/**
 * A plan's losses split from what is only "coming soon" (Scott, 1 December 2026): something lost because Insights
 * Studio does not have it yet is not a loss. Plans built before then kept both in losses; this reads either.
 */
import type { PlanImpact } from './types'

const SOON = /not in Insights Studio yet/i

export function impactLists(i: PlanImpact): { losses: string[]; comingSoon: string[] } {
  return {
    losses: i.losses.filter((s) => !SOON.test(s)),
    comingSoon: [...(i.comingSoon ?? []), ...i.losses.filter((s) => SOON.test(s))],
  }
}
