/**
 * Load Salesforce accounts into ce_sf_accounts (Scott, 1 December 2026): commercial owner, CSM, segment, line of
 * business and ARR, for Client Evaluation's list and the Migration Plan.
 *
 *   npm run load:salesforce                  # the sandbox (../.salesforce.env): into the local PGlite database only
 *   npm run load:salesforce -- --prod        # production (../.salesforce-prod.env), once read access is granted
 *
 * Read only: client-credentials OAuth, SOQL SELECT. The sandbox's data never goes to the deployed app (Scott, 30
 * November 2026), so with the sandbox the script refuses any DATABASE_URL that is not the embedded local one.
 *
 * Matching an account to Client Evaluation's accounts ("platform:id"), in this order, all kept:
 *   1. the Migration Account List's own match for the account (ce_migration_list, by its Salesforce id);
 *   2. churnzero_vx2_external_id__c: the Magnifier account code;
 *   3. churnzero_vx1_external_id__c: the 360 license group, so every 360 user set in it (read from 360).
 * Every account is loaded (about 66,000), matched or not, so a client can be linked to any of them by hand.
 */
import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { connect, warnIfServerRunning } from './_connect'

const PROD = process.argv.includes('--prod')
const ENV_FILE = PROD ? '../.salesforce-prod.env' : '../.salesforce.env'

const readEnv = (p: string) =>
  Object.fromEntries(
    readFileSync(p, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
  ) as Record<string, string>



async function main() {
  const url = process.env.DATABASE_URL ?? ''
  if (!PROD && url && !url.startsWith('pglite:')) throw new Error('Sandbox data goes into the local database only: unset DATABASE_URL or point it at pglite:, or load production with --prod.')
  const env = readEnv(ENV_FILE)
  const { soql, ACCOUNT_SELECT, accountRow } = await import('../src/lib/client-eval/sf-api')
  // Every account (Scott, 2 December 2026): a client may be linked by hand to any of them, and the link is verified
  // against this snapshot when the app has no Salesforce credentials of its own.
  const rows = await soql({ domain: env.SF_DOMAIN!, clientId: env.SF_CLIENT_ID!, clientSecret: env.SF_CLIENT_SECRET! }, ACCOUNT_SELECT, 600_000)
  console.log(`Read ${rows.length} Salesforce accounts (${PROD ? 'production' : 'sandbox'}).`)

  // 360 license groups' user sets, for the VX1 ids.
  const s360 = readEnv('../.sql360.env')
  Object.assign(process.env, { SQL360_SERVER: s360.SQL360_SERVER, SQL360_USERNAME: s360.SQL360_USERNAME, SQL360_PASSWORD: s360.SQL360_PASSWORD })
  const { q360 } = await import('../src/lib/import360/source')
  const setsOfGroup = new Map<string, string[]>()
  for (const r of await q360<{ usrset_id: number; licensegrp_id: number | null }>('SELECT usrset_id, licensegrp_id FROM iddb_ar.dbo.USRSET WHERE licensegrp_id IS NOT NULL'))
    (setsOfGroup.get(String(r.licensegrp_id)) ?? setsOfGroup.set(String(r.licensegrp_id), []).get(String(r.licensegrp_id))!).push(`360:${r.usrset_id}`)

  const { db, close, embedded } = await connect()
  const sc = await import('../src/db/schema')
  try {
    const known = new Set((await db.select({ p: sc.ceAccounts.platform, id: sc.ceAccounts.accountId }).from(sc.ceAccounts)).map((a) => `${a.p}:${a.id}`))
    const magnifier = new Map([...known].filter((k) => k.startsWith('magnifier:')).map((k) => [k.slice(10).toLowerCase(), k]))
    const fromList = new Map((await db.select({ id: sc.ceMigrationList.sfdcId, members: sc.ceMigrationList.members }).from(sc.ceMigrationList)).map((r) => [r.id, r.members as string[]]))
    const out: Array<typeof sc.ceSfAccounts.$inferInsert> = []
    for (const r of rows) {
      const id = String(r.Id)
      const members = new Set<string>()
      const how: string[] = []
      const listed = (fromList.get(id) ?? fromList.get(id.slice(0, 15)) ?? []).filter((m) => known.has(m))
      if (listed.length) {
        listed.forEach((m) => members.add(m))
        how.push('Migration Account List')
      }
      const row = accountRow(r, PROD ? 'production' : 'sandbox')
      const mag = row.vx2 ? magnifier.get(row.vx2.toLowerCase()) : undefined
      if (mag) {
        members.add(mag)
        how.push(`Magnifier code ${row.vx2}`)
      }
      const sets = row.vx1 ? (setsOfGroup.get(row.vx1) ?? []).filter((m) => known.has(m)) : []
      if (sets.length) {
        sets.forEach((m) => members.add(m))
        how.push(`360 license group ${row.vx1}`)
      }
      out.push({ ...row, members: [...members], how: how.join('; ') || null })
    }
    await db.transaction(async (tx) => {
      await tx.delete(sc.ceSfAccounts)
      for (let i = 0; i < out.length; i += 500) await tx.insert(sc.ceSfAccounts).values(out.slice(i, i + 500))
    })
    const matched = out.filter((o) => (o.members as string[]).length)
    console.log(`Loaded ${out.length}; matched to Client Evaluation: ${matched.length} (${new Set(matched.flatMap((o) => o.members as string[])).size} accounts).`)
    await warnIfServerRunning(embedded)
  } finally {
    await close()
  }
  process.exit(0)
}

main().catch((e) => {
  // A failed insert's message is the whole statement; the database's own reason is in cause.
  const err = e as Error & { cause?: Error }
  console.error(err.cause?.message ?? err.message.slice(0, 500))
  process.exit(1)
})
