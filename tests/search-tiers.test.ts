/**
 * Magnifier saved searches by migration tier (1 December 2026): the sheet's rules, alerts on schedule, and who owns
 * what. No database: search-tiers.ts tierSearches is pure.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readAlert, scheduleLabel, tierSearches, type RawExport, type RawTierSearch, type TierInputs } from '../src/lib/client-eval/search-tiers'
import { migratesAsAlert } from '../src/lib/client-eval/tier-labels'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000)

const base: Omit<TierInputs, 'searches' | 'exports'> = {
  accounts: ['GSK', ' PMPI'],
  users: [
    { accountId: 'GSK', userId: 'AARUCH', active: true },
    { accountId: 'GSK', userId: 'GONE', active: false },
    { accountId: ' PMPI', userId: 'ZOERAY', active: true },
  ],
  reports: [
    { accountId: 'GSK', criteria: 'GSK-0001', defaultCriteria: 'DEFAULT-BRAND-C' },
    { accountId: ' PMPI', criteria: 'PMPI-1', defaultCriteria: null },
  ],
}
const search = (id: string, o: Partial<RawTierSearch>): RawTierSearch => ({ _id: id, title: id, accountCode: 'GSK', userCode: 'aaruch', criteriaId: 'DEFAULT-BRAND-C:GSK-0001', createdAt: daysAgo(900), ...o })
const run = (searches: RawTierSearch[], exports: RawExport[] = []) => new Map(tierSearches({ ...base, searches, exports }, NOW).map((r) => [r.searchId, r]))

test('schedules read as people say them', () => {
  assert.equal(scheduleLabel('daily', [1, 2, 3, 4, 5]), 'Daily (Mon–Fri)')
  assert.equal(scheduleLabel('daily', [0, 1, 2, 3, 4, 5, 6]), 'Daily')
  assert.equal(scheduleLabel('daily', [1, 2, 3, 4, 5, 6, 7]), 'Daily')
  assert.equal(scheduleLabel('weekly', [7]), 'Weekly (Sun)')
  assert.equal(scheduleLabel('weekly', [0]), 'Weekly (Sun)')
  assert.equal(scheduleLabel('weekly', [1]), 'Weekly (Mon)')
  assert.equal(scheduleLabel('weekly', [1, 4]), 'Weekly (Mon, Thu)')
  assert.equal(scheduleLabel('monthly', [], [28]), 'Monthly (day 28)')
})

test('an alert is on schedule while it goes out within its interval', () => {
  assert.equal(readAlert({ scheduleType: 'daily', lastSentAt: daysAgo(3) }, NOW).onSchedule, true) // over a weekend
  assert.equal(readAlert({ scheduleType: 'daily', lastSentAt: daysAgo(6) }, NOW).onSchedule, false)
  assert.equal(readAlert({ scheduleType: 'weekly', lastSentAt: daysAgo(8) }, NOW).onSchedule, true)
  assert.equal(readAlert({ scheduleType: 'monthly', lastSentAt: daysAgo(40) }, NOW).onSchedule, false)
  // Set up yesterday and not sent yet: on schedule.
  assert.equal(readAlert({ scheduleType: 'weekly', createdAt: daysAgo(1) }, NOW).onSchedule, true)
  assert.equal(readAlert({ scheduleType: 'daily', reportingRequest: { exportTarget: 'Data Report - Ad List - XLS' } }, NOW).format, 'Ad List - XLS')
})

test('the five tiers follow the sheet', () => {
  const r = run(
    [
      search('alert', {}),
      search('recent', { updatedAt: daysAgo(30) }),
      search('year', { createdAt: daysAgo(200) }),
      search('old', {}),
      search('left', { userCode: 'gone', updatedAt: daysAgo(1) }),
      search('nocriteria', { criteriaId: 'DEFAULT-BRAND-C:OTHER', updatedAt: daysAgo(1) }),
    ],
    [{ savedSearchId: 'alert', scheduleType: 'weekly', scheduleDayOfWeek: [1], lastSentAt: daysAgo(1) }],
  )
  assert.equal(r.get('alert')!.tier, 1)
  assert.match(r.get('alert')!.why, /Weekly \(Mon\)/)
  assert.equal(r.get('alert')!.lastSource, 'alert run')
  assert.equal(r.get('recent')!.tier, 2)
  assert.equal(r.get('year')!.tier, 3)
  assert.equal(r.get('old')!.tier, 4)
  assert.equal(r.get('left')!.tier, 5)
  assert.match(r.get('left')!.why, /no longer an active member/)
  assert.equal(r.get('nocriteria')!.tier, 5)
  assert.match(r.get('nocriteria')!.why, /No enabled report/)
})

test('a late alert does not make a search tier 1, nor migrate as an alert', () => {
  const r = run([search('late', {})], [{ savedSearchId: 'late', scheduleType: 'daily', lastSentAt: daysAgo(20) }])
  const late = r.get('late')!
  assert.equal(late.tier, 2) // its last send is still recent activity
  assert.equal(migratesAsAlert(late), false)
  assert.match(late.why, /alert not sent since/)
})

test('codes match whatever their case and spacing, and searches off the snapshot are left out', () => {
  const r = run([
    search('pmpi', { accountCode: 'PMPI', userCode: 'zoeray', criteriaId: 'PMPI-1', updatedAt: daysAgo(10) }),
    search('elsewhere', { accountCode: 'DELETED' }),
  ])
  assert.equal(r.get('pmpi')!.tier, 2)
  assert.equal(r.get('pmpi')!.accountId, ' PMPI')
  assert.equal(r.get('pmpi')!.userId, 'ZOERAY')
  assert.equal(r.has('elsewhere'), false)
})

test('only tier 1 searches with an alert on schedule become alerts', () => {
  assert.equal(migratesAsAlert({ tier: 1, alerts: [{ schedule: 'daily', label: 'Daily', format: null, recipient: null, created: null, lastSent: null, onSchedule: true }] }), true)
  assert.equal(migratesAsAlert({ tier: 5, alerts: [{ schedule: 'daily', label: 'Daily', format: null, recipient: null, created: null, lastSent: null, onSchedule: true }] }), false)
  assert.equal(migratesAsAlert({ tier: 2, alerts: [] }), false)
})

test('our own people are staff, by email or by a login named for us', async () => {
  const { isStaff } = await import('../src/lib/client-eval/match')
  assert.equal(isStaff('shefali.gautam@mediaradar.com'), true)
  assert.equal(isStaff('Someone@Vivvix.com'), true)
  assert.equal(isStaff(null, 'MediaRadar Admin'), true)
  assert.equal(isStaff('patricia.zerdan@t-mobile.com', 'Patricia Zerdan'), false)
  assert.equal(isStaff(null, null), false)
})
