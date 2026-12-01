/**
 * Load the commercial team's Competitive Intel Migration Account List into ce_migration_list, for the Migration
 * Plans' package rules (lib/client-eval/migration/rules.ts).
 *
 *   npm run load:migration-list -- "<the sheet exported as .xlsx>"     # into DATABASE_URL (or local PGlite)
 *
 * The sheet (Google Sheet 1CVbN-mZ1nymxRB0VGWgQdsWS1bF1frUlWL1s6dcp9xU) is behind a Google sign-in, so it is
 * exported by hand (File > Download > .xlsx) and loaded from a laptop, like Classic. Replaces the table whole and
 * marks every plan for a check, so plans whose list rows changed are rebuilt.
 *
 * It prints two checks: rules.ts against the sheet's own Commercial, Competitive, Creative and Cohort columns
 * (they should agree; a difference means the sheet's rules changed and rules.ts needs the same change), and the
 * accounts not found in Client Evaluation.
 */
import 'dotenv/config'
import ExcelJS from 'exceljs'
import { connect, warnIfServerRunning } from './_connect'
import { matchList, parseList } from '../src/lib/client-eval/migration/list-sheet'
import { cohortOf, packagesFor, sheetCohort } from '../src/lib/client-eval/migration/rules'

async function main() {
  const file = process.argv[2]
  if (!file) throw new Error('Give the exported workbook: npm run load:migration-list -- "<file>.xlsx"')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const { accounts, usersets } = parseList(wb)

  // The rules here against the sheet's own answers.
  const differ: string[] = []
  for (const a of accounts) {
    const got = new Set(packagesFor(a).map((p) => p.key))
    for (const k of ['commercial', 'competitive', 'creative'] as const)
      if (got.has(k) !== a.sheet[k]) differ.push(`${a.name}: ${k} is ${a.sheet[k] ? 'Y' : 'N'} on the sheet, ${got.has(k) ? 'Y' : 'N'} by rules.ts`)
    const c = sheetCohort(a.sheet.cohort)
    if (c && c !== cohortOf(a)) differ.push(`${a.name}: cohort ${a.sheet.cohort} on the sheet, ${cohortOf(a)} by rules.ts`)
  }

  const { db, close, embedded } = await connect()
  const s = await import('../src/db/schema')
  try {
    const ce = await db.select({ platform: s.ceAccounts.platform, accountId: s.ceAccounts.accountId, name: s.ceAccounts.name, company: s.ceAccounts.company }).from(s.ceAccounts)
    const clients = (await db.select({ clientId: s.ceClients.clientId, name: s.ceClients.name, members: s.ceClients.members }).from(s.ceClients)).map((c) => ({ ...c, members: c.members as string[] }))
    const matched = matchList(accounts, usersets, ce, clients)
    const now = new Date()
    await db.transaction(async (tx) => {
      await tx.delete(s.ceMigrationList)
      const rows = accounts.map((a) => ({ sfdcId: a.sfdcId, name: a.name, account: a, members: matched.get(a.sfdcId)?.members ?? [], how: matched.get(a.sfdcId)?.how ?? null, loadedAt: now }))
      for (let i = 0; i < rows.length; i += 500) await tx.insert(s.ceMigrationList).values(rows.slice(i, i + 500)).onConflictDoNothing()
      // Every ready plan is compared with its inputs again (planner checkStale); changed ones are rebuilt.
      await tx.update(s.cePlans).set({ checkedAt: null })
    })
    const missing = accounts.filter((a) => !matched.has(a.sfdcId))
    console.log(`Loaded ${accounts.length} accounts from the Account List (${usersets.length} user sets on the Userset Key).`)
    console.log(`Found in Client Evaluation: ${accounts.length - missing.length}; not found: ${missing.length}.`)
    if (missing.length) console.log(missing.map((a) => `  - ${a.name} (${a.sfdcId})`).join('\n'))
    if (differ.length) console.log(`\nrules.ts disagrees with the sheet on ${differ.length}:\n${differ.slice(0, 40).map((d) => `  - ${d}`).join('\n')}`)
    else console.log('rules.ts agrees with the sheet on every account’s packages and cohort.')
    await warnIfServerRunning(embedded)
  } finally {
    await close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
