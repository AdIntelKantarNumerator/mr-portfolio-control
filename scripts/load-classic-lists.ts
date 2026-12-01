/**
 * Load MediaRadar Classic users' account lists into ce_classic_lists (Scott, 1 December 2026), so Migration Plans
 * propose them as workspaces.
 *
 *   npm run load:classic-lists                 # into DATABASE_URL (or local PGlite)
 *
 * Classic keeps a user's account list as magradar_public.user_customBrandList (one per list, ownerId = the user) and
 * user_customBrandList_companies (its companies: brands and products, sometimes hundreds of thousands). Insights
 * Studio's workspaces follow advertisers, so each list is rolled up to the top of Classic's company tree (a company
 * whose subsidiaryOf is 0 or 1, or itself), then each top company is matched by name to a GPC parent company in Prod
 * ClickHouse (reference.entity, depth 1, survivors only). A name match is a proposal, marked as such in the plan.
 *
 * Only lists of the users Client Evaluation holds for Classic, edited since LISTS_SINCE. A list of more than
 * TOO_BROAD companies is a "whole market" list, not a focus: it is recorded but not made a workspace.
 *
 * Read only everywhere: SELECTs on Classic (READ UNCOMMITTED, read-only intent) and ClickHouse (readonly=2).
 */
import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sql from 'mssql'
import { connect, warnIfServerRunning } from './_connect'
import { chQuery } from '../src/lib/clickhouse'

const LISTS_SINCE = '2025-01-01'
const TOO_BROAD = 5000
const TOP_KEEP = 300

const readEnv = (p: string) =>
  Object.fromEntries(
    readFileSync(p, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
  ) as Record<string, string>

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))
const ints = (xs: number[]) => xs.filter((x) => Number.isInteger(x)).join(',')
/** Names compared without case, punctuation, a leading "the" or a company suffix. */
const compact = (n: string) =>
  n
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^the/, '')
    .replace(/(incorporated|inc|llc|ltd|plc|corporation|corp|company|co|holdings|group)$/, '')

async function main() {
  const parent = join(process.cwd(), '..')
  const env = readEnv(join(parent, '.sqlserver.env'))
  const [server, port] = env.SQLSERVER_SERVER!.replace(/^tcp:/, '').split(',')
  const pool = await new sql.ConnectionPool({
    server: server!,
    port: port ? Number(port) : 1433,
    database: env.SQLSERVER_DATABASE,
    user: env.SQLSERVER_USERNAME,
    password: env.SQLSERVER_PASSWORD,
    options: { encrypt: true, trustServerCertificate: true, readOnlyIntent: true },
    requestTimeout: 900_000,
    connectionTimeout: 30_000,
  }).connect()
  const q = async <T = Record<string, unknown>>(text: string): Promise<T[]> => {
    if (!/^\s*SELECT\b/i.test(text)) throw new Error('Classic is read only.')
    return (await pool.request().query(`SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; ${text}`)).recordset as T[]
  }

  const { db, close, embedded } = await connect()
  const sc = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  try {
    const users = await db.select({ accountId: sc.ceUsers.accountId, userId: sc.ceUsers.userId }).from(sc.ceUsers).where(eq(sc.ceUsers.platform, 'classic'))
    const accountOf = new Map(users.map((u) => [u.userId, u.accountId]))
    console.log(`Classic users in Client Evaluation: ${users.length}.`)

    const heads = await q<{ listId: number; ownerId: number; name: string; lastEdited: Date | null; n: number }>(
      `SELECT l.listId, l.ownerId, l.name, l.lastEdited, COUNT(c.companyId) n
       FROM magradar_public.user_customBrandList l LEFT JOIN magradar_public.user_customBrandList_companies c ON c.listId = l.listId
       WHERE l.lastEdited >= '${LISTS_SINCE}' GROUP BY l.listId, l.ownerId, l.name, l.lastEdited`,
    )
    const mine = heads.filter((h) => accountOf.has(String(h.ownerId)) && h.n > 0)
    const focus = mine.filter((h) => h.n <= TOO_BROAD)
    console.log(`Lists edited since ${LISTS_SINCE}: ${heads.length}; of Client Evaluation's users: ${mine.length}; ${focus.length} small enough to be a workspace.`)

    // Each list's companies.
    const items = new Map<number, number[]>()
    let read = 0
    for (const part of chunks(focus.map((h) => h.listId), 200)) {
      for (const r of await q<{ listId: number; companyId: number }>(`SELECT listId, companyId FROM magradar_public.user_customBrandList_companies WHERE listId IN (${ints(part)})`))
        (items.get(r.listId) ?? items.set(r.listId, []).get(r.listId)!).push(r.companyId)
      read += part.length
      process.stdout.write(`\r  read ${read} of ${focus.length} lists`)
    }
    process.stdout.write('\n')

    // Climb the company tree to the top, a level at a time.
    const node = new Map<number, { parent: number | null; name: string }>()
    let want = [...new Set([...items.values()].flat())]
    for (let level = 0; want.length && level < 15; level++) {
      for (const part of chunks(want, 2000))
        for (const r of await q<{ companyId: number; subsidiaryOf: number | null; name: string | null }>(`SELECT companyId, subsidiaryOf, name FROM magradar_public.companies WHERE companyId IN (${ints(part)})`)) {
          const top = r.subsidiaryOf == null || r.subsidiaryOf === 0 || r.subsidiaryOf === 1 || r.subsidiaryOf === r.companyId
          node.set(r.companyId, { parent: top ? null : r.subsidiaryOf, name: String(r.name ?? '').trim() })
        }
      want = [...new Set([...node.values()].map((n) => n.parent).filter((p): p is number => p != null && !node.has(p)))]
      console.log(`  company tree level ${level + 1}: ${node.size} companies known, ${want.length} parents to read`)
    }
    const topOf = (id: number) => {
      let x = id
      for (let i = 0; i < 20; i++) {
        const n = node.get(x)
        if (!n || n.parent == null || !node.has(n.parent)) return x
        x = n.parent
      }
      return x
    }

    // GPC parent companies by name (Prod ClickHouse).
    const ch = readEnv(join(parent, '.clickhouse.env'))
    const config = { env: 'prod' as const, url: (ch.CLICKHOUSE_PROD_URL || 'http://10.232.80.7:8123').replace(/\/+$/, ''), user: ch.CLICKHOUSE_PROD_USER ?? '', password: ch.CLICKHOUSE_PROD_PASSWORD ?? '' }
    const gpc = new Map<string, { id: string; name: string }>()
    for (const r of await chQuery<{ id: number; n: string }>(
      config,
      `SELECT entity_id AS id, coalesce(display_name, legal_name) AS n FROM reference.entity WHERE depth = 1 AND (current_entity_id IS NULL OR current_entity_id = entity_id) AND n IS NOT NULL`,
      {},
      { max_execution_time: '60' },
    )) {
      const k = compact(r.n)
      if (k.length >= 3 && !gpc.has(k)) gpc.set(k, { id: String(r.id), name: r.n })
    }
    console.log(`GPC parent companies by name: ${gpc.size}.`)

    const rows = mine.map((h) => {
      const base = { listId: String(h.listId), accountId: accountOf.get(String(h.ownerId))!, userId: String(h.ownerId), name: h.name?.trim() || `List ${h.listId}`, edited: h.lastEdited instanceof Date ? h.lastEdited.toISOString().slice(0, 10) : null, items: h.n }
      if (h.n > TOO_BROAD) return { ...base, advertisers: 0, top: [], tooBroad: true }
      const count = new Map<number, number>()
      for (const c of items.get(h.listId) ?? []) {
        const t = topOf(c)
        count.set(t, (count.get(t) ?? 0) + 1)
      }
      const top = [...count]
        .sort((a, b) => b[1] - a[1])
        .slice(0, TOP_KEEP)
        .map(([id, brands]) => {
          const name = node.get(id)?.name || `Company ${id}`
          const g = gpc.get(compact(name))
          return { id: String(id), name, brands, ...(g ? { gpc: g } : {}) }
        })
      return { ...base, advertisers: count.size, top, tooBroad: false }
    })
    await db.transaction(async (tx) => {
      await tx.delete(sc.ceClassicLists)
      for (const part of chunks(rows, 200)) await tx.insert(sc.ceClassicLists).values(part)
      // Plans of clients with Classic users are compared with their inputs again.
      await tx.update(sc.cePlans).set({ checkedAt: null })
    })
    const kept = rows.filter((r) => !r.tooBroad)
    const tops = kept.flatMap((r) => r.top)
    console.log(`Loaded ${rows.length} lists (${rows.length - kept.length} too broad). Top companies matched to GPC by name: ${tops.filter((t) => 'gpc' in t).length} of ${tops.length}.`)
    await warnIfServerRunning(embedded)
  } finally {
    await pool.close()
    await close()
  }
  process.exit(0)
}

main().catch((e) => {
  console.error((e as Error).message)
  process.exit(1)
})
