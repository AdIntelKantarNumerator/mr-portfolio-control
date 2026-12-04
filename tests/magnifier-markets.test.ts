import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAGNIFIER_MARKET_ID, MAGNIFIER_NATIONAL } from '../src/lib/client-eval/migration/magnifier-markets'

test('Magnifier market codes map to distinct global market ids', () => {
  const ids = Object.values(MAGNIFIER_MARKET_ID)
  assert.equal(ids.length, 209)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.every((x) => Number.isInteger(x) && x > 0))
})

test('look-alike Magnifier markets go to the right places', () => {
  assert.equal(MAGNIFIER_MARKET_ID.DET, 22)
  assert.equal(MAGNIFIER_MARKET_ID.DALL, 18)
  assert.equal(MAGNIFIER_MARKET_ID.PORT, 54) // Portland, OR
  assert.equal(MAGNIFIER_MARKET_ID.PRTL, 53) // Portland-Auburn, ME
  assert.equal(MAGNIFIER_MARKET_ID.COLM, 17) // Columbus, OH
  assert.equal(MAGNIFIER_MARKET_ID.CLGA, 147) // Columbus, GA
  assert.equal(MAGNIFIER_MARKET_ID.TRIC, 104) // Tri-Cities, set by hand
})

test("Magnifier's national markets are not local markets", () => {
  for (const x of MAGNIFIER_NATIONAL) assert.equal(MAGNIFIER_MARKET_ID[x], undefined)
})
