/**
 * Refreshing the Salesforce snapshot (ce_sf_accounts) from the app, by the Refresh button or nightly (Scott,
 * 2 December 2026: "I hope it can be done from the application ... include the nightly refresh"). Read only: SOQL
 * SELECT from Salesforce, SELECT from 360.
 *
 * The same load runs from a laptop (scripts/load-salesforce.ts) for the sandbox, or when this deployment has no
 * Salesforce credentials. Progress goes to ce_sources under platform "salesforce", like the other snapshots.
 *
 * Matching an account to Client Evaluation's accounts ("platform:id"), all kept:
 *   1. the Migration Account List's own match for the account (ce_migration_list, by its Salesforce id);
 *   2. churnzero_vx2_external_id__c: the Magnifier account code;
 *   3. churnzero_vx1_external_id__c: the 360 license group, so every 360 user set in it (read from 360).
 */
import { eq } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceAccounts, ceMigrationList, ceSfAccounts, ceSources } from '@/db/schema'
import { live360Configured, q360 } from '@/lib/import360/source'
import { clearSfCache } from './salesforce'
import { accountRow, ACCOUNT_SELECT, sfConfigFromEnv, soql, type SfConfig } from './sf-api'
import { runSfAiMatch, SF_AI_SOURCE } from './sf-ai-match'

export const SF_SOURCE = 'salesforce'

type Progress = (step: string) => Promise<void>

/** Read every Salesforce account, match it, and replace the snapshot in one transaction. */
export async function loadSalesforce(d: Database, cfg: SfConfig, source: 'production' | 'sandbox', progress: Progress = async () => {}): Promise<{ accounts: number; matched: number; members: number }> {
  await progress('Reading Salesforce accounts')
  const rows = await soql(cfg, ACCOUNT_SELECT, 600_000)
  if (rows.length < 100) throw new Error(`Salesforce returned only ${rows.length} accounts; the snapshot was left as it was.`)

  await progress('Reading 360 license groups')
  const setsOfGroup = new Map<string, string[]>()
  for (const r of await q360<{ usrset_id: number; licensegrp_id: number | null }>('SELECT usrset_id, licensegrp_id FROM iddb_ar.dbo.USRSET WHERE licensegrp_id IS NOT NULL'))
    (setsOfGroup.get(String(r.licensegrp_id)) ?? setsOfGroup.set(String(r.licensegrp_id), []).get(String(r.licensegrp_id))!).push(`360:${r.usrset_id}`)

  await progress('Matching to Client Evaluation')
  const known = new Set((await d.select({ p: ceAccounts.platform, id: ceAccounts.accountId }).from(ceAccounts)).map((a) => `${a.p}:${a.id}`))
  const magnifier = new Map([...known].filter((k) => k.startsWith('magnifier:')).map((k) => [k.slice(10).toLowerCase(), k]))
  const fromList = new Map((await d.select({ id: ceMigrationList.sfdcId, members: ceMigrationList.members }).from(ceMigrationList)).map((r) => [r.id, r.members as string[]]))
  const out: Array<typeof ceSfAccounts.$inferInsert> = []
  for (const r of rows) {
    const row = accountRow(r, source)
    const members = new Set<string>()
    const how: string[] = []
    const listed = (fromList.get(row.sfdcId) ?? fromList.get(row.sfdcId.slice(0, 15)) ?? []).filter((m) => known.has(m))
    if (listed.length) {
      listed.forEach((m) => members.add(m))
      how.push('Migration Account List')
    }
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

  await progress('Saving')
  await d.transaction(async (tx) => {
    await tx.delete(ceSfAccounts)
    for (let i = 0; i < out.length; i += 500) await tx.insert(ceSfAccounts).values(out.slice(i, i + 500))
  })
  clearSfCache()
  const matched = out.filter((o) => (o.members as string[]).length)
  return { accounts: out.length, matched: matched.length, members: new Set(matched.flatMap((o) => o.members as string[])).size }
}

// ------------------------------------------------------------------ from the app

/** Salesforce credentials and 360 (for the license groups) are both needed here. */
export const sfRefreshable = () => sfConfigFromEnv() !== null && live360Configured()

export interface SfSourceInfo {
  status: string
  step: string | null
  loadedAt: string | null
  loadedBy: string | null
  error: string | null
  counts: Record<string, number> | null
  refreshable: boolean
}

const STALE_MS = 20 * 60_000

export async function sfSource(d: Database): Promise<SfSourceInfo> {
  const [r] = await d.select().from(ceSources).where(eq(ceSources.platform, SF_SOURCE)).limit(1)
  const stale = r?.status === 'running' && r.startedAt && Date.now() - r.startedAt.getTime() > STALE_MS
  return {
    status: stale ? 'failed' : (r?.status ?? 'empty'),
    step: r?.step ?? null,
    loadedAt: r?.loadedAt?.toISOString() ?? null,
    loadedBy: r?.loadedBy ?? null,
    error: stale ? 'The refresh stopped without finishing.' : (r?.error ?? null),
    counts: (r?.counts as Record<string, number> | null) ?? null,
    refreshable: sfRefreshable(),
  }
}

/** Start a refresh; returns at once. Refuses when not configured or already running. */
export async function startSfRefresh(d: Database, by: string | null): Promise<{ ok: true } | { error: string }> {
  const cfg = sfConfigFromEnv()
  if (!cfg) return { error: 'Salesforce is not configured on this server (SALESFORCE_DOMAIN, SALESFORCE_CLIENT_ID, SALESFORCE_CLIENT_SECRET).' }
  if (!live360Configured()) return { error: '360 is not reachable from this server, and the Salesforce match needs its license groups.' }
  const [cur] = await d.select().from(ceSources).where(eq(ceSources.platform, SF_SOURCE)).limit(1)
  if (cur?.status === 'running' && cur.startedAt && Date.now() - cur.startedAt.getTime() < STALE_MS) return { error: 'Salesforce is already refreshing.' }
  const row = { platform: SF_SOURCE, status: 'running', step: 'Starting', done: 0, total: 0, startedAt: new Date(), error: null, loadedBy: by }
  await d.insert(ceSources).values(row).onConflictDoUpdate({ target: ceSources.platform, set: row })
  void (async () => {
    try {
      const counts = await loadSalesforce(d, cfg, 'production', async (step) => {
        await d.update(ceSources).set({ step }).where(eq(ceSources.platform, SF_SOURCE))
      })
      await d.update(ceSources).set({ status: 'ready', step: null, loadedAt: new Date(), counts }).where(eq(ceSources.platform, SF_SOURCE))
      console.log(`[salesforce] refreshed by ${by ?? 'someone'}: ${counts.accounts} accounts, ${counts.matched} matched`)
      // Then the model's best guesses for the clients still unmatched (only those whose inputs changed are asked again).
      const r = await startSfAiMatch(d, by)
      if ('error' in r) console.error('[salesforce] AI matching not started:', r.error)
    } catch (err) {
      console.error('[salesforce] refresh failed', err)
      const e = ((err as { cause?: Error })?.cause ?? err) as Error
      await d
        .update(ceSources)
        .set({ status: 'failed', step: null, error: String(e?.message ?? e).slice(0, 500) })
        .where(eq(ceSources.platform, SF_SOURCE))
        .catch(() => {})
    }
  })()
  return { ok: true }
}

/** The model's best-guess matches (sf-ai-match.ts): status, and starting a run in the background. */
export async function sfAiSource(d: Database): Promise<SfSourceInfo> {
  const [r] = await d.select().from(ceSources).where(eq(ceSources.platform, SF_AI_SOURCE)).limit(1)
  const stale = r?.status === 'running' && r.startedAt && Date.now() - r.startedAt.getTime() > 3 * 3_600_000
  return {
    status: stale ? 'failed' : (r?.status ?? 'empty'),
    step: r?.step ?? null,
    loadedAt: r?.loadedAt?.toISOString() ?? null,
    loadedBy: r?.loadedBy ?? null,
    error: stale ? 'The run stopped without finishing.' : (r?.error ?? null),
    counts: (r?.counts as Record<string, number> | null) ?? null,
    refreshable: true,
  }
}

export async function startSfAiMatch(d: Database, by: string | null, opts: { limit?: number } = {}): Promise<{ ok: true } | { error: string }> {
  const s = await sfAiSource(d)
  if (s.status === 'running') return { error: 'AI matching is already running.' }
  void runSfAiMatch(d, by, opts).catch((err) => console.error('[salesforce] AI matching failed', err))
  return { ok: true }
}

/** The hour in New York, where the commercial team is. */
const nyHour = (t: Date) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(t))

/** Nightly: at 2 a.m. New York time, if the snapshot is older than 12 hours. Checked every 15 minutes. */
export const NIGHTLY_HOUR = 2

let ticker: ReturnType<typeof setInterval> | null = null
export function startSfNightly(d: Database) {
  if (ticker || !sfConfigFromEnv()) return
  const tick = async () => {
    try {
      const now = new Date()
      if (nyHour(now) !== NIGHTLY_HOUR || !sfRefreshable()) return
      const s = await sfSource(d)
      if (s.status === 'running' || (s.loadedAt && now.getTime() - Date.parse(s.loadedAt) < 12 * 3_600_000)) return
      const r = await startSfRefresh(d, 'nightly')
      if ('error' in r) console.error('[salesforce] nightly refresh not started:', r.error)
    } catch (err) {
      console.error('[salesforce] nightly check failed', err)
    }
  }
  ticker = setInterval(() => void tick(), 15 * 60_000)
  ticker.unref?.()
  console.log('[salesforce] nightly refresh scheduled for 2 a.m. New York time')
}
