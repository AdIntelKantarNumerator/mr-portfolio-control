/**
 * Migration Plan review (1 December 2026): edits applied over a built plan, report phases from the report-builder
 * sheet, coming-soon losses, and moving an account between clients. No database.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEdits, itemKey, splitKey, type PlanEdit } from '../src/lib/client-eval/migration/edits'
import { impactLists } from '../src/lib/client-eval/migration/impact'
import { mediaPhase, reportPhase } from '../src/lib/client-eval/migration/report-phases'
import { cleanEdit } from '../src/lib/client-eval/migration/plan-edits'
import { cluster } from '../src/lib/client-eval/match'
import type { MigrationPlan, PlanAccount } from '../src/lib/client-eval/migration/types'
import type { Described } from '../src/lib/import360/decode'

const acct = (key: string, name: string, from: Array<[string, string]>): PlanAccount => ({
  key,
  name,
  type: { value: 'brand_agency', why: '' },
  from: from.map(([k, n]) => ({ key: k, platform: k.split(':')[0] as '360', name: n, activeUsers: 1 })),
  why: '',
  contract: { lookbackYears: { value: 5, why: '' }, includePreliminary: { value: true, why: '' } },
  packages: [{ key: 'competitive', name: 'Competitive', kind: 'base', why: '', starting: true }],
  coverage: { media: [{ id: 101, name: 'Network TV', type: 'Television', status: 'kept' }], withheld: [{ name: 'AVOD', why: 'premium' }], countries: [{ code: 'US', name: 'United States', why: '' }], widened: [] },
  seats: 0,
})

const plan = (): MigrationPlan => ({
  version: 5,
  clientId: '360:1',
  client: 'Sinclair',
  built: '2026-12-01',
  depth: 'full',
  summary: [],
  organization: { name: 'Sinclair', why: '' },
  accounts: [acct('A1', 'Sinclair', [['360:1', 'Sinclair TV'], ['360:2', 'Sinclair Digital']]), acct('A2', 'Tennis Channel', [['360:3', 'Tennis Channel']])],
  users: [
    { key: 'a@x.com', name: 'Ann', email: 'a@x.com', account: 'A1', role: { value: 'analyst', why: '' }, create: { value: true, why: 'recent' }, lastSeen: '2026-11-01', logins: [{ platform: '360', account: 'Sinclair Digital', login: 'ann', lastSeen: '2026-11-01', active: true }] },
    { key: 'b@x.com', name: 'Bob', email: 'b@x.com', account: 'A1', role: { value: 'analyst', why: '' }, create: { value: false, why: 'old' }, lastSeen: '2025-01-01', logins: [{ platform: '360', account: 'Sinclair TV', login: 'bob', lastSeen: '2025-01-01', active: true }] },
  ],
  workspaces: [
    {
      key: 'W1',
      account: 'A1',
      name: 'My Brands',
      source: '360 reporting profile',
      users: ['a@x.com'],
      sets: [{ set: 'advertisers', items: [{ entityType: 118, name: 'Acme', legacy: { platform: '360', list: 'My Brands', id: '9' }, gpc: { id: '77', name: 'Acme', how: 'followed' } }], more: 0 }],
      why: '',
    },
  ],
  impact: { media: [], gains: [], losses: ['360: Radio not in Insights Studio yet.', 'Sinclair: 7 years of history today; 2 lost.'], notInV1: [] },
  checklist: [],
  review: { verdict: 'ok', issues: [], model: null },
  deckFocus: [],
  notes: [],
})

const e = (kind: PlanEdit['kind'], target: string, value: PlanEdit['value']): PlanEdit => ({ kind, target, value, by: 'scott@x.com', byName: 'Scott', at: '2026-12-01T12:00:00Z' })

test('media and package edits replace the recommendation and are marked', () => {
  const r = applyEdits(plan(), [
    e('media', 'A1', { ids: [101, 501, 9999], label: 'Sinclair' }),
    e('package', 'A1', { packages: ['competitive', 'creative', 'ai_assistant'], lookbackYears: 3, includePreliminary: false, countries: ['US', 'CA'], label: 'Sinclair' }),
  ])
  const a = r.plan.accounts.find((x) => x.key === 'A1')!
  assert.deepEqual(a.coverage.media.map((m) => [m.name, m.status]), [['Network TV', 'kept'], ['AVOD', 'added']])
  assert.ok(!a.coverage.withheld.some((w) => w.name === 'AVOD'), 'an added premium medium is no longer withheld')
  assert.deepEqual(a.packages.map((p) => p.key), ['competitive', 'creative', 'ai_assistant'])
  assert.equal(a.contract.lookbackYears.value, 3)
  assert.equal(a.contract.includePreliminary.value, false)
  assert.deepEqual(a.coverage.countries.map((c) => c.code), ['US', 'CA'])
  assert.equal(r.marks['media:A1']!.by, 'Scott')
  assert.equal(r.stale.length, 0)
})

test('an edit made on something a rebuild renamed is stale, not applied', () => {
  const r = applyEdits(plan(), [e('media', 'A2', { ids: [101], label: 'Not Tennis' }), e('user', 'b@x.com', { create: true, label: 'Robert' })])
  assert.equal(r.stale.length, 2)
  assert.equal(r.plan.users.find((u) => u.key === 'b@x.com')!.create.value, false)
})

test('users: create toggled, seats follow', () => {
  const r = applyEdits(plan(), [e('user', 'b@x.com', { create: true, label: 'Bob' })])
  const b = r.plan.users.find((u) => u.key === 'b@x.com')!
  assert.equal(b.create.value, true)
  assert.match(b.create.why, /set by Scott/)
  assert.equal(r.plan.accounts.find((a) => a.key === 'A1')!.seats, 2)
})

test('accounts: a legacy account split out takes its users; merged accounts disappear', () => {
  const split = applyEdits(plan(), [e('accounts', '*', { assign: { '360:2': 'new' } })])
  const n = split.plan.accounts.find((a) => a.key === splitKey('360:2'))!
  assert.equal(n.name, 'Sinclair Digital')
  assert.deepEqual(split.plan.accounts.find((a) => a.key === 'A1')!.from.map((f) => f.key), ['360:1'])
  assert.equal(split.plan.users.find((u) => u.key === 'a@x.com')!.account, n.key, 'Ann uses Sinclair Digital')
  assert.equal(split.plan.workspaces[0]!.account, n.key, "Ann's workspace follows her")

  const merged = applyEdits(plan(), [e('accounts', '*', { assign: { '360:3': 'A1' } })])
  assert.deepEqual(merged.plan.accounts.map((a) => a.key), ['A1'])
  assert.equal(merged.plan.accounts[0]!.from.length, 3)
})

test('workspaces: skipped, items removed and added', () => {
  const w = plan().workspaces[0]!
  const r = applyEdits(plan(), [e('workspace', 'W1', { skip: true, removed: [itemKey(w.sets[0]!.items[0]!)], added: [{ set: 'categories', entityType: 103, id: '12', name: 'Beer' }], label: 'My Brands' })])
  const ws = r.plan.workspaces[0]!
  assert.equal(ws.skip, true)
  assert.deepEqual(ws.sets.map((s) => s.set), ['categories'], 'an emptied list is dropped')
  assert.equal(ws.sets[0]!.items[0]!.added, true)
  assert.equal(ws.sets[0]!.items[0]!.gpc!.id, '12')
})

test('edits keep only known values', () => {
  assert.deepEqual(cleanEdit('media', { ids: [101, 201, 'x'], label: 'A' }), { ids: [101], label: 'A' }, 'inactive or unknown media are dropped')
  assert.throws(() => cleanEdit('package', { packages: ['ai_assistant'], lookbackYears: 5, countries: ['US'] }), /package/)
  assert.throws(() => cleanEdit('package', { packages: ['competitive'], lookbackYears: 9, countries: ['US'] }), /History/)
  const pk = cleanEdit('package', { packages: ['competitive', 'nope'], lookbackYears: 2, includePreliminary: 'yes', countries: ['US', 'FR'], label: 'A' })
  assert.deepEqual(pk, { packages: ['competitive'], lookbackYears: 2, includePreliminary: false, countries: ['US'], label: 'A' })
})

test('losses that are only "not in Insights Studio yet" are coming soon', () => {
  const { losses, comingSoon } = impactLists(plan().impact)
  assert.deepEqual(losses, ['Sinclair: 7 years of history today; 2 lost.'])
  assert.deepEqual(comingSoon, ['360: Radio not in Insights Studio yet.'])
})

const described = (o: Partial<Described>): Described => ({ type: { id: 1, name: 'Trend' }, rows: [], columns: [], pages: [], data: [{ e: 800, label: '$', calc: 0, demo: false }], sortedByName: false, selections: [], time: { e: 735, label: null, from: null, to: null, periods: 1 }, includePromos: false, ...o })

test('report phases: the latest field decides, media the earliest', () => {
  assert.equal(reportPhase(described({ rows: [{ e: 118, label: 'Advertiser' }], columns: [{ e: 301, label: 'Media' }] }), () => undefined).phase, 1)
  const genre = reportPhase(described({ rows: [{ e: 325, label: 'Program Genre' }] }), () => undefined)
  assert.equal(genre.phase, 3)
  assert.deepEqual(genre.because, ['Genre (3)'])
  const print = reportPhase(described({ selections: [{ mpt: 2, e: 300, label: 'Submedia', picked: [{ id: 1, name: 'Magazines' }, { id: 2, name: 'Outdoor' }], excluded: [] }] }), () => undefined)
  assert.equal(print.phase, 2, 'a print report is useful once magazines are in')
  assert.deepEqual(print.laterMedia, ['Outdoor'])
  assert.equal(reportPhase(described({ time: { e: 728, label: null, from: null, to: null, periods: 1 } }), (x) => (x === 728 ? 'Broadcast week' : undefined)).phase, 2)
  const odd = reportPhase(described({ rows: [{ e: 4242, label: 'Something new' }] }), () => undefined)
  assert.deepEqual(odd.unknown, ['Something new'])
  assert.equal(mediaPhase('Spot TV'), 1)
  assert.equal(mediaPhase('Cinema'), 3)
})

test('a moved account leaves its client and joins the other', () => {
  const keys = ['360:1', '360:2', '360:3']
  const auto = [{ a: '360:1', b: '360:2', kind: 'domain' as const, why: 'same domain' }]
  const before = cluster(keys, auto, new Map(), [], [])
  assert.equal(before.length, 2)
  const after = cluster(keys, auto, new Map(), [], [{ kind: 'move', member: '360:2', withMember: '360:3' }])
  const groups = after.map((c) => c.members.join(','))
  assert.deepEqual(groups.sort(), ['360:1', '360:2,360:3'])
})

test('names: the client and an account renamed, other edits still find the account', () => {
  const r = applyEdits(plan(), [
    e('name', 'client', { name: 'Sinclair Inc.', label: 'Sinclair' }),
    e('name', 'A1', { name: 'Sinclair Broadcast', label: 'Sinclair' }),
    e('media', 'A1', { ids: [101], label: 'Sinclair' }),
  ])
  assert.equal(r.plan.client, 'Sinclair Inc.')
  assert.equal(r.plan.clientRenamedFrom, 'Sinclair')
  assert.equal(r.plan.organization.name, 'Sinclair Inc.')
  const a = r.plan.accounts.find((x) => x.key === 'A1')!
  assert.equal(a.name, 'Sinclair Broadcast')
  assert.equal(a.renamedFrom, 'Sinclair')
  assert.equal(r.stale.length, 0, 'the media edit names the account as built')
  assert.equal(r.marks['name:A1']!.by, 'Scott')
  assert.equal(applyEdits(plan(), [e('name', 'client', { name: 'X', label: 'Not Sinclair' })]).stale.length, 1)
  assert.throws(() => cleanEdit('name', { name: '   ', label: 'A' }), /empty/)
  assert.deepEqual(cleanEdit('name', { name: '  Sinclair   Inc. ', label: 'Sinclair' }), { name: 'Sinclair Inc.', label: 'Sinclair' })
})

test('report phases follow the re-read sheet: filter-level fields, more measures, calculations', () => {
  const none = () => undefined
  assert.equal(reportPhase(described({ rows: [{ e: 797, label: 'DOW' }], selections: [{ mpt: 1, e: 920, label: 'Advertiser', picked: [{ id: 1, name: 'Acme' }], excluded: [] }] }), none).phase, 1)
  assert.equal(reportPhase(described({ data: [{ e: 820, label: 'GRPE', calc: 0, demo: true }, { e: 807, label: 'Pages', calc: 0, demo: false }] }), none).phase, 1)
  assert.equal(reportPhase(described({ rows: [{ e: 483, label: 'Transaction Type' }] }), none).phase, 4)
  const calc = reportPhase(described({ data: [{ e: 800, label: '$', calc: 7, demo: false }, { e: 838, label: 'Clicks', calc: 0, demo: false }] }), none, () => 'growth %')
  assert.equal(calc.phase, 4)
  assert.deepEqual(calc.unknown, [])
  assert.equal(reportPhase(described({ data: [{ e: 800, label: '$', calc: 3, demo: false }] }), none, () => 'vertical %').phase, 1)
})
