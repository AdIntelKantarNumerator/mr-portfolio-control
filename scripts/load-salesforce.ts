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
 * Accounts with no ARR and no match are not loaded.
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

type Rec = Record<string, unknown>

async function soql(env: Record<string, string>, q: string): Promise<Rec[]> {
  const host = env.SF_DOMAIN!.replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const tok = (await fetch(`https://${host}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.SF_CLIENT_ID!, client_secret: env.SF_CLIENT_SECRET! }),
  }).then((r) => r.json())) as { access_token?: string; instance_url?: string; error_description?: string }
  if (!tok.access_token) throw new Error(`Salesforce sign-in failed: ${tok.error_description ?? 'no token'}`)
  const auth = { authorization: `Bearer ${tok.access_token}` }
  const versions = (await fetch(`${tok.instance_url}/services/data/`, { headers: auth }).then((r) => r.json())) as Array<{ version: string }>
  const v = versions.map((x) => x.version).sort((a, b) => Number(b) - Number(a))[0]
  let r = (await fetch(`${tok.instance_url}/services/data/v${v}/query?q=${encodeURIComponent(q)}`, { headers: auth }).then((x) => x.json())) as { records?: Rec[]; nextRecordsUrl?: string; message?: string }[] | { records?: Rec[]; nextRecordsUrl?: string }
  if (Array.isArray(r)) throw new Error(`Salesforce: ${r[0]?.message ?? 'query failed'}`)
  const out = [...(r.records ?? [])]
  while (r.nextRecordsUrl) {
    r = (await fetch(`${tok.instance_url}${r.nextRecordsUrl}`, { headers: auth }).then((x) => x.json())) as { records?: Rec[]; nextRecordsUrl?: string }
    out.push(...(r.records ?? []))
  }
  return out
}

const s = (v: unknown) => (v == null || v === '' ? null : String(v).trim())

async function main() {
  const url = process.env.DATABASE_URL ?? ''
  if (!PROD && url && !url.startsWith('pglite:')) throw new Error('Sandbox data goes into the local database only: unset DATABASE_URL or point it at pglite:, or load production with --prod.')
  const env = readEnv(ENV_FILE)
  const rows = await soql(
    env,
    `SELECT Id, Name, Owner.Name, Account_Manager__r.Name, Client_Segment__c, CE_Segment__c, Line_of_Business__c, ARR_Current_Year__c, Client_Partner_Tier__c, churnzero_vx1_external_id__c, churnzero_vx2_external_id__c
     FROM Account WHERE ARR_Current_Year__c > 0 OR churnzero_vx1_external_id__c != null OR churnzero_vx2_external_id__c != null`,
  )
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
      const vx2 = s(r.churnzero_vx2_external_id__c)
      const mag = vx2 ? magnifier.get(vx2.toLowerCase()) : undefined
      if (mag) {
        members.add(mag)
        how.push(`Magnifier code ${vx2}`)
      }
      const vx1 = s(r.churnzero_vx1_external_id__c)
      const sets = vx1 ? (setsOfGroup.get(vx1) ?? []).filter((m) => known.has(m)) : []
      if (sets.length) {
        sets.forEach((m) => members.add(m))
        how.push(`360 license group ${vx1}`)
      }
      const arr = Number(r.ARR_Current_Year__c) || null
      if (!members.size && !arr) continue
      const owner = r.Owner as Rec | null
      const csm = r.Account_Manager__r as Rec | null
      out.push({
        sfdcId: id,
        name: s(r.Name) ?? id,
        owner: s(owner?.Name),
        csm: s(csm?.Name),
        segment: s(r.Client_Segment__c),
        ceSegment: s(r.CE_Segment__c),
        lineOfBusiness: s(r.Line_of_Business__c),
        arr,
        tier: s(r.Client_Partner_Tier__c),
        vx1,
        vx2,
        members: [...members],
        how: how.join('; ') || null,
        source: PROD ? 'production' : 'sandbox',
      })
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
  console.error((e as Error).message)
  process.exit(1)
})
