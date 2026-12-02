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
 * The load itself is src/lib/client-eval/sf-refresh.ts, which the app also runs (its Refresh button, and nightly)
 * once it has Salesforce credentials of its own; this script is for the sandbox, or a deployment without them.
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
  // 360's license groups, for the VX1 ids.
  const s360 = readEnv('../.sql360.env')
  Object.assign(process.env, { SQL360_SERVER: s360.SQL360_SERVER, SQL360_USERNAME: s360.SQL360_USERNAME, SQL360_PASSWORD: s360.SQL360_PASSWORD })
  const { loadSalesforce } = await import('../src/lib/client-eval/sf-refresh')

  const { db, close, embedded } = await connect()
  try {
    const r = await loadSalesforce(db, { domain: env.SF_DOMAIN!, clientId: env.SF_CLIENT_ID!, clientSecret: env.SF_CLIENT_SECRET! }, PROD ? 'production' : 'sandbox', async (step) => console.log(`  ${step}`))
    // The same status row the app's refresh writes, so the page says when it was loaded.
    const sc = await import('../src/db/schema')
    const row = { platform: 'salesforce', status: 'ready', step: null, startedAt: new Date(), loadedAt: new Date(), loadedBy: 'laptop', error: null, counts: r }
    await db.insert(sc.ceSources).values(row).onConflictDoUpdate({ target: sc.ceSources.platform, set: row })
    console.log(`Loaded ${r.accounts} Salesforce accounts (${PROD ? 'production' : 'sandbox'}); matched to Client Evaluation: ${r.matched} (${r.members} accounts).`)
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
