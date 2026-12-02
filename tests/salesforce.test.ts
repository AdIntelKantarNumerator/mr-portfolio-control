/**
 * Salesforce alignment (2 December 2026): the read-only account row, and account ids. No database, no network.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountRow, ACCOUNT_SELECT, looksLikeAccountId, sfConfigFromEnv } from '../src/lib/client-eval/sf-api'

test('an Account record becomes a snapshot row: team, contract end, ids', () => {
  const r = accountRow(
    {
      Id: '0016Q00001YjRmHQAV',
      Name: ' Amazon.com ',
      Type: 'Customer',
      Line_of_Business__c: 'Brand & Agency',
      ARR_Current_Year__c: 4658961.4,
      Next_Renewal_Date__c: '2026-12-22',
      churnzero_vx1_external_id__c: 1350,
      churnzero_vx2_external_id__c: '',
      Owner: { Name: 'Tom Bonelli' },
      Client_Partner__r: { Name: 'Tom Bonelli' },
      Account_Manager__r: { Name: 'Emmy McMaster' },
      Buy_Side_Rep__r: null,
    },
    'production',
  )
  assert.equal(r.name, 'Amazon.com')
  assert.equal(r.owner, 'Tom Bonelli')
  assert.equal(r.csm, 'Emmy McMaster')
  assert.equal(r.contractEnd, '2026-12-22')
  assert.equal(r.vx1, '1350')
  assert.equal(r.vx2, null)
  assert.deepEqual(r.reps.map((x) => x.role), ['Owner', 'Client Partner', 'CSM'])
})

test('only SELECTs of Account ids', () => {
  assert.match(ACCOUNT_SELECT, /^SELECT [\s\S]* FROM Account$/)
  assert.ok(looksLikeAccountId('001Rl00000Exw53IAB'))
  assert.ok(looksLikeAccountId('001Rl00000Exw53'))
  assert.ok(!looksLikeAccountId("001Rl00000Exw53' OR Id != '"))
  assert.ok(!looksLikeAccountId('0066Q00001YjRmH'), 'an opportunity id is not an account')
  assert.equal(sfConfigFromEnv({}), null)
})
