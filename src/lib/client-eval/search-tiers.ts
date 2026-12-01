/**
 * Magnifier saved searches by migration tier, with their alerts (Scott, 1 December 2026), following the
 * "Magnifier Saved Searches and Alerts - Migration Analysis" sheet:
 *
 *   1  Replicate: an alert on it runs on schedule.
 *   2  Replicate: created, saved or alerted within 90 days.
 *   3  Review: last activity within the last year. Not migrated.
 *   4  Low priority: nothing for over a year. Not migrated.
 *   5  Skip: Magnifier does not show it. The owner is no longer an active member of the account, or no enabled report
 *      of the account uses its criteria. Nobody can use it today.
 *
 * Tiers 1 and 2 migrate as Insights Studio saved views, one per owner (workspaces are not shareable yet). A saved
 * view whose alert runs on schedule also migrates as an alert, once Insights Studio has alerts.
 *
 * Sources: Magnifier's MongoDB criteriaService.savedSearches (the search) and exportService.scheduledExports (its
 * alerts, by savedSearchId); MySQL for membership and each account's enabled reports, whose criteria a search names
 * as "<DEFAULT_CRITERIA_ID>:<CRITERIA_ID>". Magnifier does not log a search opened from its menu, so last activity
 * understates use; an alert is the strongest evidence.
 */
import type { MongoClient } from 'mongodb'
/** Kept here rather than imported from saved-searches.ts, which reads the database. */
const mongoUrl = () => process.env.MAGNIFIER_MONGO_URL?.trim() || null
import { RECENT_DAYS, YEAR_DAYS, type SearchAlert, type Tier } from './tier-labels'
export { MIGRATE_TIERS, RECENT_DAYS, YEAR_DAYS, TIER_LABEL, TIER_SHORT, migratesAsAlert, type SearchAlert, type Tier } from './tier-labels'



export interface SearchTierRow {
  searchId: string
  accountId: string
  userId: string
  title: string
  tier: Tier
  why: string
  lastActivity: string | null
  lastSource: string | null
  alerts: SearchAlert[]
}

export interface RawTierSearch {
  _id: unknown
  title?: string
  userCode?: string
  accountCode?: string
  criteriaId?: string
  createdAt?: Date
  updatedAt?: Date
  modifiedAt?: Date
}

export interface RawExport {
  savedSearchId?: unknown
  scheduleType?: string
  scheduleDayOfWeek?: number[]
  scheduleDayOfMonth?: number[]
  userEmail?: string
  reportingRequest?: { exportTarget?: string }
  createdAt?: Date
  lastSentAt?: Date
}

const DAY_MS = 86_400_000
/** How long past its interval an alert may go unsent before it is late: a daily alert skips weekends. */
const LATE_AFTER: Record<string, number> = { daily: 4, weekly: 9, monthly: 35 }
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const iso = (d: Date | undefined | null) => (d instanceof Date && !Number.isNaN(+d) ? d.toISOString().slice(0, 10) : null)
const key = (s: unknown) => String(s ?? '').trim().toLowerCase()

export function scheduleLabel(type: string | undefined, dow: number[] = [], dom: number[] = []): string {
  const t = (type ?? '').toLowerCase()
  // Magnifier counts Monday 1 to Sunday 7 (0 is Sunday too): Sunday sorts last.
  const days = [...new Set(dow.map((d) => (d % 7 === 0 ? 7 : d)))].sort((a, b) => a - b)
  const named = days.map((d) => DOW[d] ?? String(d))
  const run = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1]! + 1)
  const span = days.length === 7 ? '' : run ? `${named[0]}–${named.at(-1)}` : named.join(', ')
  if (t === 'daily') return span ? `Daily (${span})` : 'Daily'
  if (t === 'weekly') return span ? `Weekly (${span})` : 'Weekly'
  if (t === 'monthly') return dom.length ? `Monthly (day ${[...dom].sort((a, b) => a - b).join(', ')})` : 'Monthly'
  return type || 'Scheduled'
}

export function readAlert(e: RawExport, now: number): SearchAlert {
  const sched = (e.scheduleType ?? '').toLowerCase()
  const limit = (LATE_AFTER[sched] ?? 35) * DAY_MS
  const ref = e.lastSentAt instanceof Date ? +e.lastSentAt : e.createdAt instanceof Date ? +e.createdAt : 0
  return {
    schedule: sched || 'scheduled',
    label: scheduleLabel(e.scheduleType, e.scheduleDayOfWeek, e.scheduleDayOfMonth),
    format: e.reportingRequest?.exportTarget?.replace(/^Data Report - /, '') || null,
    recipient: e.userEmail?.trim().toLowerCase() || null,
    created: iso(e.createdAt),
    lastSent: iso(e.lastSentAt),
    onSchedule: !!ref && now - ref <= limit,
  }
}

export interface TierInputs {
  searches: RawTierSearch[]
  exports: RawExport[]
  /** The snapshot's Magnifier accounts. */
  accounts: string[]
  /** Membership: each account's users and whether they are active on it. */
  users: Array<{ accountId: string; userId: string; active: boolean }>
  /** Each account's enabled reports' criteria ids. */
  reports: Array<{ accountId: string; criteria: string | null; defaultCriteria: string | null }>
}

/** Every search on the snapshot's accounts, tiered. Searches on accounts outside the snapshot are left out. */
export function tierSearches(inp: TierInputs, now = Date.now()): SearchTierRow[] {
  const account = new Map(inp.accounts.map((a) => [key(a), a]))
  const member = new Map<string, { userId: string; active: boolean }>()
  for (const u of inp.users) member.set(`${key(u.accountId)}|${key(u.userId)}`, { userId: u.userId, active: u.active })
  const criteria = new Set<string>()
  for (const r of inp.reports) {
    const a = key(r.accountId)
    const c = (r.criteria ?? '').trim()
    const d = (r.defaultCriteria ?? '').trim()
    criteria.add(`${a}|${key(`${d}:${c}`)}`)
    if (c) criteria.add(`${a}|${key(c)}`)
    if (d) criteria.add(`${a}|${key(d)}`)
  }
  const alertsBy = new Map<string, SearchAlert[]>()
  for (const e of inp.exports) {
    const id = String(e.savedSearchId ?? '')
    if (id) (alertsBy.get(id) ?? alertsBy.set(id, []).get(id)!).push(readAlert(e, now))
  }

  const out: SearchTierRow[] = []
  for (const s of inp.searches) {
    const accountId = account.get(key(s.accountCode))
    if (!accountId) continue
    const id = String(s._id)
    const m = member.get(`${key(s.accountCode)}|${key(s.userCode)}`)
    const alerts = alertsBy.get(id) ?? []
    const dates: Array<[number, string]> = []
    if (s.createdAt instanceof Date) dates.push([+s.createdAt, 'created'])
    for (const d of [s.updatedAt, s.modifiedAt]) if (d instanceof Date && (!(s.createdAt instanceof Date) || +d - +s.createdAt > 60_000)) dates.push([+d, 'modified'])
    for (const a of alerts) if (a.lastSent) dates.push([Date.parse(a.lastSent), 'alert run'])
    const last = dates.sort((p, q) => q[0] - p[0])[0]
    const days = last ? Math.floor((now - last[0]) / DAY_MS) : Infinity
    const running = alerts.filter((a) => a.onSchedule)

    let tier: Tier
    let why: string
    if (!m?.active) {
      tier = 5
      why = 'Owner is no longer an active member of the account'
    } else if (!criteria.has(`${key(s.accountCode)}|${key(s.criteriaId)}`)) {
      tier = 5
      why = 'No enabled report of the account uses its criteria'
    } else if (running.length) {
      tier = 1
      why = `Alert running: ${running.map((a) => a.label).join('; ')}`
    } else if (days <= RECENT_DAYS) {
      tier = 2
      why = `${last![1] === 'created' ? 'Created' : last![1] === 'modified' ? 'Saved' : 'Alert sent'} ${days} day${days === 1 ? '' : 's'} ago`
    } else if (days <= YEAR_DAYS) {
      tier = 3
      why = `Last activity ${days} days ago: confirm with the account owner`
    } else {
      tier = 4
      why = last ? `Nothing since ${new Date(last[0]).toISOString().slice(0, 10)}` : 'No activity on record'
    }
    if (alerts.length && !running.length && tier < 5) why += ` (alert not sent since ${alerts.map((a) => a.lastSent ?? 'set-up').sort().at(-1)})`
    out.push({
      searchId: id,
      accountId,
      userId: m?.userId ?? String(s.userCode ?? '').trim(),
      title: s.title?.trim() || 'Untitled search',
      tier,
      why,
      lastActivity: last ? new Date(last[0]).toISOString().slice(0, 10) : null,
      lastSource: last?.[1] ?? null,
      alerts,
    })
  }
  return out
}


async function connect(): Promise<MongoClient> {
  const url = mongoUrl()
  if (!url) throw new Error('Magnifier MongoDB is not configured here (MAGNIFIER_MONGO_URL).')
  const mod = (await import('mongodb')) as unknown as typeof import('mongodb') & { default?: typeof import('mongodb') }
  const MongoClient = mod.MongoClient ?? mod.default!.MongoClient
  const c = new MongoClient(url, { useUnifiedTopology: true, serverSelectionTimeoutMS: 15_000, socketTimeoutMS: 300_000 })
  await c.connect()
  return c
}

/** Every saved search and alert, read once (read only, on a secondary), and tiered against the snapshot. */
export async function readSearchTiers(inp: Omit<TierInputs, 'searches' | 'exports'>): Promise<SearchTierRow[]> {
  const c = await connect()
  try {
    const [searches, exports] = await Promise.all([
      c
        .db('criteriaService')
        .collection<RawTierSearch>('savedSearches')
        .find({}, { projection: { title: 1, userCode: 1, accountCode: 1, criteriaId: 1, createdAt: 1, updatedAt: 1, modifiedAt: 1 } })
        .toArray(),
      c
        .db('exportService')
        .collection<RawExport>('scheduledExports')
        .find(
          {},
          { projection: { savedSearchId: 1, scheduleType: 1, scheduleDayOfWeek: 1, scheduleDayOfMonth: 1, userEmail: 1, 'reportingRequest.exportTarget': 1, createdAt: 1, lastSentAt: 1 } },
        )
        .toArray(),
    ])
    return tierSearches({ ...inp, searches, exports })
  } finally {
    await c.close()
  }
}
