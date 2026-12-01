/**
 * Saved-search migration tiers' names and the alert shape, apart from search-tiers.ts so the page can use them
 * without the server's MongoDB code.
 */
export type Tier = 1 | 2 | 3 | 4 | 5
export const MIGRATE_TIERS: readonly Tier[] = [1, 2]
export const RECENT_DAYS = 90
export const YEAR_DAYS = 365

export const TIER_LABEL: Record<Tier, string> = {
  1: 'Replicate · alert running',
  2: 'Replicate · recent activity',
  3: 'Review · activity in the last year',
  4: 'Low priority · nothing for over a year',
  5: 'Skip · not visible in Magnifier',
}
export const TIER_SHORT: Record<Tier, string> = { 1: 'Alert running', 2: 'Recent', 3: 'Review', 4: 'Low priority', 5: 'Not visible' }

export interface SearchAlert {
  /** daily | weekly | monthly, as Magnifier stores it */
  schedule: string
  /** "Daily (Mon–Fri)", "Weekly (Mon)", "Monthly (day 28)" */
  label: string
  /** "Ad List - XLS", "4 Creatives / Slide"... */
  format: string | null
  recipient: string | null
  created: string | null
  lastSent: string | null
  /** On schedule: sent within its interval (or set up within it). Late: not sent for longer. */
  onSchedule: boolean
}

/** An alert to recreate in Insights Studio: one running on schedule, on a search that migrates. */
export const migratesAsAlert = (r: { tier?: Tier; alerts?: SearchAlert[] }) => r.tier === 1 && !!r.alerts?.some((a) => a.onSchedule)
