/**
 * The commercial team's Migration Rules (lib/client-eval/migration/rules.ts), the Account List workbook reader and
 * the match to Client Evaluation (list-sheet.ts), and the Holdcos decision (list.ts). The rule cases are the rows of
 * the sheet's "Migration Rules" tab as of 1 December 2026.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { cohortOf, isHoldco, packageCaveats, packagesFor, planPackages, sheetCohort, type ListAccount } from '../src/lib/client-eval/migration/rules'
import { listKey, matchList, parseList } from '../src/lib/client-eval/migration/list-sheet'
import { isHoldingFromList, type ListRow } from '../src/lib/client-eval/migration/list'

const acct = (o: Partial<ListAccount>): ListAccount => ({
  sfdcId: 'X',
  name: 'Acme',
  type: 'Brand',
  tier: 'Core',
  arr: 50_000,
  ultimateParent: null,
  p360: 'N',
  classic: 'N',
  winmo: 'N',
  magnifier: 'N',
  dataFeed: false,
  dataConcern: false,
  accountSwitching: false,
  readyDate: null,
  gatedBy: null,
  usersToMigrate: null,
  weeks: null,
  complete: null,
  migrationTier: null,
  approach: null,
  csm: null,
  notes: null,
  sheet: { commercial: false, competitive: false, creative: false, cohort: null },
  ...o,
})
const keys = (a: ListAccount) => packagesFor(a).map((p) => p.key).sort().join(' + ') || 'none'

test('Migration rules: the sheet’s rule table', () => {
  assert.equal(keys(acct({ magnifier: 'Y' })), 'creative', 'Magnifier -> Creative')
  assert.equal(keys(acct({ classic: 'Y', arr: 24_999 })), 'commercial', 'Classic below the threshold -> Commercial')
  assert.equal(keys(acct({ classic: 'Y', arr: 25_000 })), 'commercial + competitive', 'Classic at the threshold -> both')
  assert.equal(keys(acct({ winmo: 'Y', arr: 900_000 })), 'commercial', 'Winmo -> Commercial, whatever the ARR')
  assert.equal(keys(acct({ p360: 'Y' })), 'competitive', '360 -> Competitive')
  assert.equal(keys(acct({ p360: 'Y', classic: 'Y', arr: 1 })), 'commercial + competitive', '360 and Classic')
  assert.equal(keys(acct({ p360: 'Y', winmo: 'Y' })), 'commercial + competitive', '360 and Winmo')
  assert.equal(keys(acct({ dataFeed: true })), 'none', 'Data Feed only')
  assert.equal(keys(acct({ magnifier: 'Y', p360: 'Media Add-On' })), 'creative', 'Magnifier + narrow 360: Creative only')
  assert.equal(keys(acct({ classic: 'Media Add-On', arr: 1_000_000 })), 'none', 'a media add-on counts toward nothing')
  assert.equal(keys(acct({ p360: 'Y', classic: 'Y', winmo: 'Y', magnifier: 'Y' })), 'commercial + competitive + creative')
})

test('Migration rules: what a person must still decide', () => {
  assert.match(packageCaveats(acct({ magnifier: 'Y', p360: 'Media Add-On' })).join(' '), /needs confirmation/)
  assert.match(packageCaveats(acct({ classic: 'Media Add-On' })).join(' '), /review case by case/)
  assert.match(packageCaveats(acct({ dataFeed: true })).join(' '), /its own wave/)
  assert.match(packageCaveats(acct({ classic: 'Y', arr: 10_000 })).join(' '), /below \$25,000/)
  assert.deepEqual(packageCaveats(acct({ p360: 'Y' })), [])
})

test('Migration rules: cohorts, top-down, first match wins', () => {
  assert.equal(cohortOf(acct({ p360: 'Y', ultimateParent: 'WPP' })), '5')
  assert.equal(cohortOf(acct({ p360: 'Y', ultimateParent: 'Stagwell Global LLC', dataFeed: true })), '5', 'holdco before data feed')
  assert.equal(cohortOf(acct({ sfdcId: '001Rl00001RZbpRIAT', p360: 'Y', ultimateParent: 'Dentsu Group' })), '5', 'Dentsu by Include override')
  assert.equal(cohortOf(acct({ sfdcId: '001Rl00000Exv9NIAR', p360: 'Y', ultimateParent: 'Interpublic Group (IPG) FCB' })), '1', 'R/GA excluded though its parent is a holdco')
  assert.equal(cohortOf(acct({ p360: 'Y', dataFeed: true })), '4')
  assert.equal(cohortOf(acct({ p360: 'Y', magnifier: 'Y' })), '3')
  assert.equal(cohortOf(acct({ p360: 'Y', classic: 'Y' })), '2')
  assert.equal(cohortOf(acct({ p360: 'Y', type: 'Publisher' })), '2', 'single-platform publisher')
  assert.equal(cohortOf(acct({ p360: 'Y', type: 'Agency' })), '1')
  assert.equal(cohortOf(acct({ classic: 'Media Add-On' })), 'Review')
  assert.equal(cohortOf(acct({ magnifier: 'Y', p360: 'Media Add-On' })), '1', 'a narrow 360 is not a second platform')
  assert.equal(isHoldco({ sfdcId: 'Z', ultimateParent: 'Horizon Media' }), false, 'Horizon Media is not on the holdco list')
  assert.equal(sheetCohort('W2 Medium Complexity'), '2')
  assert.equal(sheetCohort('5'), '5')
})

test('Migration rules: a plan account’s packages', () => {
  const two = planPackages([acct({ name: 'Brand A', p360: 'Y' }), acct({ name: 'Brand B', magnifier: 'Y' })], ['360'])
  assert.deepEqual(two.packages.map((p) => p.key), ['competitive', 'creative'])
  assert.match(two.packages[1]!.why, /^Brand B: Magnifier/)
  assert.equal(two.onList, true)
  // Not on the list: the platforms Client Evaluation sees; Classic cannot know its ARR.
  const off = planPackages([], ['classic', 'magnifier'])
  assert.deepEqual(off.packages.map((p) => p.key), ['commercial', 'creative'], 'no more "Classic with Magnifier: Creative only"')
  assert.equal(off.onList, false)
  assert.match(off.caveats.join(' '), /ARR is not known/)
})

async function workbook(): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook()
  const list = wb.addWorksheet('Account List')
  list.addRow(['Account', 'Type', 'Total ARR', '360', 'Classic', 'Winmo', 'Magnifier', 'Commercial', 'Competitive', 'Creative', 'Data Feed', 'Cohort', 'Data Concern', 'Account Switching', 'Earliest Ready Date', 'SFDC Account ID', 'Est. Migration Weeks', 'Est. Migration Complete', 'Migration Approach', 'Notes'])
  list.addRow(['Acme Holdings, Inc.', 'Brand', 30_000, 'N', 'Y', 'N', 'Y', 'Y', 'Y', 'Y', 'N', '3', 'Y', 'N', 'Mar 1, 2027', 'SF1', 4, 46520, 'Guided', 'Check the renewal'])
  list.addRow(['Zenith Media Services', 'Agency', { formula: 'B1*2', result: 95_013 }, 'Y', 'Media Add-On', 'N', 'N', 'N', 'Y', 'N', 'N', '5', 'N', 'Y', null, 'SF2', null, null, 'Invalid Date', null])
  list.addRow(['Nowhere Co', 'Other', 1, 'Y', 'N', 'N', 'N', 'N', 'Y', 'N', 'N', '2', 'N', 'N', null, 'SF3', null, null, null, null])
  const key = wb.addWorksheet('Src Userset Key')
  key.addRow(['Userset (Account)', 'SFDC Account ID', 'Ultimate Parent'])
  key.addRow(['Publicis Zenith Media - AI', 'SF2', 'Publicis Groupe S.A.'])
  return wb
}

test('Migration list: the workbook is read by its column labels', async () => {
  const { accounts, usersets } = parseList(await workbook())
  assert.equal(accounts.length, 3)
  const [acme, zenith] = accounts
  assert.equal(acme!.arr, 30_000)
  assert.equal(acme!.readyDate, '2027-03-01')
  assert.equal(acme!.complete, '2027-05-13', 'an Excel day number')
  assert.equal(acme!.dataConcern, true)
  assert.equal(zenith!.arr, 95_013, 'a formula’s result')
  assert.equal(zenith!.classic, 'Media Add-On')
  assert.equal(zenith!.approach, null, '"Invalid Date" is empty')
  assert.equal(zenith!.ultimateParent, 'Publicis Groupe S.A.')
  assert.equal(cohortOf(zenith!), '5')
  assert.deepEqual(usersets, [{ name: 'Publicis Zenith Media - AI', sfdcId: 'SF2', ultimateParent: 'Publicis Groupe S.A.' }])
  // The rules agree with the sheet's own columns.
  for (const a of accounts) {
    const got = new Set(packagesFor(a).map((p) => p.key))
    assert.deepEqual([got.has('commercial'), got.has('competitive'), got.has('creative')], [a.sheet.commercial, a.sheet.competitive, a.sheet.creative], a.name)
    assert.equal(cohortOf(a), sheetCohort(a.sheet.cohort), a.name)
  }
})

test('Migration list: a sheet without a needed column is refused', async () => {
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('Account List').addRow(['Account', 'SFDC Account ID'])
  wb.getWorksheet('Account List')!.addRow(['Acme', 'SF1'])
  wb.addWorksheet('Src Userset Key').addRow(['Userset (Account)', 'SFDC Account ID'])
  assert.throws(() => parseList(wb), /no "Total ARR"/)
})

test('Migration list: matched by user set, then by name', async () => {
  const { accounts, usersets } = parseList(await workbook())
  const ce = [
    { platform: '360', accountId: '41314', name: 'Publicis Zenith Media - AI', company: 'Publicis Media' },
    { platform: 'magnifier', accountId: 'ACME', name: 'Acme Holdings', company: null },
    { platform: 'classic', accountId: '77', name: 'Acme Holdings Inc', company: null },
  ]
  const clients = [{ clientId: 'c1', name: 'Acme Holdings', members: ['magnifier:ACME', 'classic:77'] }]
  const m = matchList(accounts, usersets, ce, clients)
  assert.deepEqual(m.get('SF2')?.members, ['360:41314'])
  assert.deepEqual(m.get('SF1')?.members, ['classic:77', 'magnifier:ACME'], 'a client found by name brings all its accounts')
  assert.equal(m.has('SF3'), false)
  assert.equal(listKey('Acme Holdings, Inc.'), listKey('acme holdings'))
})

test('Migration list: a holding company when most of what the list knows is a holdco', () => {
  const row = (id: string, parent: string | null, members: string[]): ListRow => ({ sfdcId: id, account: acct({ sfdcId: id, p360: 'Y', ultimateParent: parent }), members, how: null })
  const rows = [row('H', 'WPP', ['360:1', '360:2']), row('B', 'Nissan', ['360:3', '360:4', '360:5'])]
  const by = new Map<string, ListRow[]>()
  for (const r of rows) for (const m of r.members) (by.get(m) ?? by.set(m, []).get(m)!).push(r)
  assert.equal(isHoldingFromList(['360:1', '360:2', '360:9'], by), true)
  assert.equal(isHoldingFromList(['360:1', '360:3', '360:4', '360:5'], by), false, 'a brand holding its agency team’s user set')
  assert.equal(isHoldingFromList(['360:9'], by), false, 'not on the list')
})
